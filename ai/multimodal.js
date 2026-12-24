// Backend Unified Multimodal Intelligence Engine: POST / GET /api/multimodal
// Actions: 'upload' | 'process' | 'analyze' | 'list' | 'get' | 'delete'
// Supports Images, PDF, DOCX/DOC, PPTX/PPT, XLSX/XLS, CSV/Text/Code, Audio, Video.
// Enforces strict magic-byte validation, size/type limits, user_id ownership isolation (403 on cross-user),
// temporary workspace auto-cleanup, and prompt-injection sanitization.

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const CogniCore = require('./cogni-core.js');

const ORIGIN = process.env.ALLOWED_ORIGIN || '*';
const hits = new Map();
const attachmentStore = new Map(); // attachmentId -> { id, userId, name, ext, mediaType, size, extractedText, metadata, locations, chunksCount, createdAt }
const MAX_ATTACHMENTS = 120;
const RETENTION_MS = 30 * 60 * 1000;

function sweepExpiredAttachments() {
  const now = Date.now();
  for (const [id, rec] of attachmentStore.entries()) {
    if (now - rec.createdAt > RETENTION_MS) {
      attachmentStore.delete(id);
    }
  }
}

function sanitizeUserId(raw) {
  return String(raw || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 48);
}

function resolveUser(req) {
  const hUid = sanitizeUserId(req.headers && req.headers['x-cogni-user-id']);
  const bUid = sanitizeUserId((req.body && req.body.userId) || (req.query && req.query.userId));
  if (hUid && bUid && hUid !== bUid) {
    return { ok: false, status: 403, error: 'Cross-user attachment access denied (userId mismatch).' };
  }
  return { ok: true, userId: hUid || bUid || 'default' };
}

function extractZipXmlMapNode(buf) {
  const out = {};
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  let i = 0;
  while (i + 30 < b.length) {
    if (b.readUInt32LE(i) === 0x04034b50) {
      const compMethod = b.readUInt16LE(i + 8);
      const compSize = b.readUInt32LE(i + 18);
      const nameLen = b.readUInt16LE(i + 26);
      const extraLen = b.readUInt16LE(i + 28);
      const nameStart = i + 30;
      const fileName = b.subarray(nameStart, nameStart + nameLen).toString('utf8');
      const dataStart = nameStart + nameLen + extraLen;
      if (compSize > 0 && dataStart + compSize <= b.length &&
        (/^(?:word\/document\.xml|xl\/workbook\.xml|xl\/sharedStrings\.xml|xl\/worksheets\/sheet\d+\.xml|ppt\/slides\/slide\d+\.xml|ppt\/notesSlides\/notesSlide\d+\.xml)$/i.test(fileName))) {
        const slice = b.subarray(dataStart, dataStart + compSize);
        try {
          let rawXml = '';
          if (compMethod === 0) rawXml = slice.toString('utf8');
          else if (compMethod === 8) rawXml = zlib.inflateRawSync(slice).toString('utf8');
          if (rawXml) out[fileName] = rawXml;
        } catch (e) { }
      }
      i = dataStart + Math.max(1, compSize);
    } else {
      i++;
    }
  }
  return out;
}

function extractPdfTextNode(buf) {
  const raw = buf.toString('latin1', 0, Math.min(buf.length, 2000000));
  const pagesMatch = raw.match(/\/Type\s*\/Page\b/g);
  const estPages = pagesMatch ? Math.max(1, pagesMatch.length) : 1;
  const parts = [];
  const textStreams = raw.match(/BT[\s\S]{1,12000}?ET/g) || [];
  let pageCursor = 1;
  textStreams.forEach((blk, idx) => {
    const tjRe = /\(([^()\\]{3,160})\)\s*(?:Tj|TJ|')/g;
    let m;
    const lineWords = [];
    while ((m = tjRe.exec(blk)) !== null) {
      const clean = m[1].replace(/[^\x20-\x7E]/g, ' ').replace(/\s+/g, ' ').trim();
      const alpha = (clean.match(/[a-zA-Z0-9]/g) || []).length;
      if (clean.length >= 2 && alpha / Math.max(1, clean.length) >= 0.55) {
        lineWords.push(clean);
      }
    }
    if (lineWords.length) {
      const estP = Math.min(estPages, Math.max(1, Math.ceil(((idx + 1) / Math.max(1, textStreams.length)) * estPages)));
      if (estP !== pageCursor || !parts.length) pageCursor = estP;
      parts.push(`[Page ${pageCursor}] ${lineWords.join(' ')}`);
    }
  });
  return {
    estimatedPages: estPages,
    text: parts.join('\n').slice(0, 60000),
    isScannedLikely: parts.length === 0
  };
}

function extractAudioMetadataNode(buf, ext) {
  const meta = { format: ext.toUpperCase(), durationSec: 0, sampleRateHz: 0, channels: 0 };
  if (ext === 'wav' && buf.length >= 44) {
    meta.channels = buf.readUInt16LE(22);
    meta.sampleRateHz = buf.readUInt32LE(24);
    const byteRate = buf.readUInt32LE(28);
    if (byteRate > 0) meta.durationSec = Number(((buf.length - 44) / byteRate).toFixed(2));
  }
  return meta;
}

function extractVideoMetadataNode(buf, ext) {
  const meta = { format: ext.toUpperCase(), durationSec: 0, width: 0, height: 0 };
  // Parse ISO BMFF mvhd timescale & duration when mp4/mov
  const mvhdIdx = buf.indexOf(Buffer.from('mvhd'));
  if (mvhdIdx >= 4 && mvhdIdx + 24 < buf.length) {
    const version = buf[mvhdIdx + 4];
    const timescale = version === 1 ? buf.readUInt32BE(mvhdIdx + 24) : buf.readUInt32BE(mvhdIdx + 16);
    const dur = version === 1 ? Number(buf.readBigUInt64BE(mvhdIdx + 28)) : buf.readUInt32BE(mvhdIdx + 20);
    if (timescale > 0 && dur > 0) meta.durationSec = Number((dur / timescale).toFixed(2));
  }
  return meta;
}

async function processAttachmentBuffer({ name, mimeType = '', buffer, userId = 'default', preExtractedText = '' }) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || '');
  const validation = CogniCore.validateMultimodalAttachment({ name, mimeType, size: bytes.length, bytes });
  if (!validation.valid) {
    return { ok: false, error: validation.error, reason: validation.reason, validation };
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-mm-'));
  try {
    const { safeName, ext, mediaType } = validation;
    let extractedText = String(preExtractedText || '').trim();
    const metadata = { name: safeName, ext, mediaType, sizeBytes: bytes.length };

    if (!extractedText) {
      if (['txt', 'csv', 'tsv', 'md', 'json', 'log', 'xml', 'html', 'css', 'js', 'ts', 'py', 'java', 'c', 'cpp', 'svg', 'srt', 'vtt'].includes(ext)) {
        extractedText = bytes.toString('utf8').slice(0, 60000);
        if ((ext === 'srt' || ext === 'vtt') && typeof CogniCore.parseSubtitleText === 'function') {
          const cues = CogniCore.parseSubtitleText(extractedText, ext);
          metadata.subtitleCuesCount = cues.length;
          if (cues.length) {
            extractedText = cues.map(c => `[${c.tsLabel}]${c.speaker ? ` ${c.speaker}:` : ''} ${c.text}`).join('\n').slice(0, 60000);
          }
        }
      } else if (ext === 'docx' || ext === 'pptx' || ext === 'xlsx') {
        const xmlMap = extractZipXmlMapNode(bytes);
        if (ext === 'docx' && xmlMap['word/document.xml']) {
          const parsedDoc = CogniCore.parseDocxSectionsFromXml(xmlMap['word/document.xml']);
          extractedText = parsedDoc.text;
          metadata.sectionsCount = parsedDoc.sections.length;
          metadata.tablesCount = parsedDoc.tables.length;
        } else if (ext === 'pptx') {
          const parsedPpt = CogniCore.parsePptxSlidesFromXmlFiles(xmlMap);
          extractedText = parsedPpt.text;
          metadata.slidesCount = parsedPpt.slides.length;
        } else if (ext === 'xlsx') {
          const parsedXlsx = CogniCore.parseXlsxSheetsFromXmlFiles(xmlMap);
          extractedText = parsedXlsx.text;
          metadata.sheetsCount = parsedXlsx.sheets.length;
        }
      } else if (ext === 'doc' || ext === 'ppt' || ext === 'xls') {
        const ascii = bytes.toString('latin1').replace(/[^\x20-\x7E\n\r\t]/g, ' ').replace(/\s+/g, ' ').trim();
        extractedText = ascii.slice(0, 20000);
        metadata.legacyNote = 'Extracted readable strings from legacy binary Office file.';
      } else if (ext === 'pdf') {
        const pdfRes = extractPdfTextNode(bytes);
        extractedText = pdfRes.text;
        metadata.estimatedPages = pdfRes.estimatedPages;
        metadata.isScannedLikely = pdfRes.isScannedLikely;
      }
    }

    if (mediaType === 'audio') {
      Object.assign(metadata, extractAudioMetadataNode(bytes, ext));
    } else if (mediaType === 'video') {
      Object.assign(metadata, extractVideoMetadataNode(bytes, ext));
    } else if (mediaType === 'image') {
      if (ext === 'png' && bytes.length >= 24) {
        metadata.width = bytes.readUInt32BE(16);
        metadata.height = bytes.readUInt32BE(20);
      }
    }

    const sanitized = CogniCore.sanitizeUntrustedContent(extractedText, safeName);
    const id = 'att_' + crypto.randomBytes(8).toString('hex');
    const chunkInfo = CogniCore.chunkAndRetrieveDocument(sanitized.cleanText, '', { maxChunks: 6 });
    const wordCount = sanitized.cleanText ? sanitized.cleanText.trim().split(/\s+/).filter(Boolean).length : 0;
    metadata.wordCount = wordCount;
    if (metadata.isScannedLikely) {
      metadata.extractionStatus = 'partial_scanned';
      metadata.ocrNotice = 'This PDF appears to be scanned/image-only with minimal embedded text. Server-side OCR is not installed; attach clear page screenshots for vision analysis when a vision-capable provider is active.';
    } else if (mediaType === 'audio' || mediaType === 'video' || (mediaType === 'image' && !wordCount)) {
      metadata.extractionStatus = 'binary_metadata_only';
    } else {
      metadata.extractionStatus = 'complete';
    }

    sweepExpiredAttachments();
    if (attachmentStore.size >= MAX_ATTACHMENTS) {
      const oldest = attachmentStore.keys().next().value;
      if (oldest) attachmentStore.delete(oldest);
    }

    const record = {
      id,
      userId,
      name: safeName,
      ext,
      mediaType,
      size: bytes.length,
      extractedText: sanitized.cleanText,
      hadInjectionBlocked: sanitized.hadInjection,
      metadata,
      locations: chunkInfo.citedLocations,
      totalChunks: chunkInfo.totalChunks,
      createdAt: Date.now()
    };
    attachmentStore.set(id, record);

    return {
      ok: true,
      attachmentId: id,
      userId,
      validation,
      metadata,
      hadInjectionBlocked: sanitized.hadInjection,
      locations: chunkInfo.citedLocations,
      totalChunks: chunkInfo.totalChunks,
      previewText: sanitized.cleanText.slice(0, 600)
    };
  } finally {
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (e) { }
  }
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', ORIGIN);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Cogni-User-Id, Authorization');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0] || 'anon';
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter(t => now - t < 60000);
  if (recent.length >= 40) return res.status(429).json({ ok: false, error: 'rate_limited' });
  hits.set(ip, [...recent, now]);

  const auth = resolveUser(req);
  if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });

  const body = req.method === 'GET' ? (req.query || {}) : (req.body || {});
  const action = String(body.action || (req.method === 'GET' ? 'list' : 'upload')).toLowerCase();
  sweepExpiredAttachments();

  if (action === 'upload' || action === 'process') {
    const name = String(body.name || '');
    const b64 = String(body.base64Data || '').replace(/^data:[^;]+;base64,/, '');
    const buffer = b64 ? Buffer.from(b64, 'base64') : Buffer.from(String(body.textContent || ''), 'utf8');
    const result = await processAttachmentBuffer({
      name,
      mimeType: String(body.mimeType || ''),
      buffer,
      userId: auth.userId,
      preExtractedText: String(body.extractedText || '')
    });
    return res.status(result.ok ? 200 : 400).json(result);
  }

  if (action === 'list') {
    const list = Array.from(attachmentStore.values())
      .filter(a => a.userId === auth.userId)
      .map(a => ({ id: a.id, name: a.name, mediaType: a.mediaType, size: a.size, metadata: a.metadata, totalChunks: a.totalChunks }));
    return res.status(200).json({ ok: true, userId: auth.userId, attachments: list });
  }

  if (action === 'get' || action === 'delete') {
    const id = String(body.attachmentId || body.id || '');
    const rec = attachmentStore.get(id);
    if (!rec) return res.status(404).json({ ok: false, error: 'Attachment not found or expired' });
    if (rec.userId !== auth.userId) {
      return res.status(403).json({ ok: false, error: 'Access denied: attachment belongs to another user.' });
    }
    if (action === 'delete') {
      attachmentStore.delete(id);
      return res.status(200).json({ ok: true, deleted: true, id });
    }
    return res.status(200).json({ ok: true, attachment: { id: rec.id, name: rec.name, mediaType: rec.mediaType, metadata: rec.metadata, previewText: rec.extractedText.slice(0, 1200) } });
  }

  if (action === 'analyze') {
    const ids = Array.isArray(body.attachmentIds) ? body.attachmentIds : [body.attachmentId].filter(Boolean);
    const query = String(body.query || '');
    const contexts = [];
    for (const id of ids) {
      const rec = attachmentStore.get(String(id));
      if (!rec) continue;
      if (rec.userId !== auth.userId) {
        return res.status(403).json({ ok: false, error: 'Access denied: cannot analyze another user attachment.' });
      }
      const chunked = CogniCore.chunkAndRetrieveDocument(rec.extractedText, query, { maxChunks: 6 });
      const totalC = chunkInfoTotal(rec, chunked);
      const matchedC = Array.isArray(chunked.chunks) ? chunked.chunks.length : 0;
      contexts.push({
        id: rec.id,
        name: rec.name,
        mediaType: rec.mediaType,
        extractionStatus: rec.metadata?.extractionStatus || 'complete',
        ocrNotice: rec.metadata?.ocrNotice || null,
        citedLocations: chunked.citedLocations,
        wasSubsetRetrieval: chunked.wasSubsetRetrieval,
        totalChunks: totalC,
        matchedChunkCount: matchedC,
        coveragePct: totalC > 0 ? Math.min(100, Math.round((matchedC / totalC) * 100)) : 0,
        excerpts: chunked.chunks
      });
    }
    return res.status(200).json({ ok: true, userId: auth.userId, contexts });
  }

  return res.status(400).json({ ok: false, error: 'Unsupported multimodal action' });
};

function chunkInfoTotal(rec, chunked) {
  return (chunked && chunked.totalChunks) || rec.totalChunks || 0;
}

module.exports.processAttachmentBuffer = processAttachmentBuffer;
module.exports.extractZipXmlMapNode = extractZipXmlMapNode;
module.exports.extractPdfTextNode = extractPdfTextNode;
module.exports.extractAudioMetadataNode = extractAudioMetadataNode;
module.exports.extractVideoMetadataNode = extractVideoMetadataNode;
module.exports.attachmentStore = attachmentStore;

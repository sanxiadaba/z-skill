// Speech/subtitle rules shared by speak.mjs and check.mjs.
// Rules are deliberately word-level and severity-graded: a high-risk ambiguous
// word is an error (it commonly misleads TTS), while stable default readings are
// only warnings (guidance, not a blanket ban on polyphonic characters).
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const POLYPHONES_FILE = path.join(HERE, 'polyphones.json');

// Code identifiers/acronyms that Chinese TTS tends to read as a word or mangle
// (argv -> "arg-vee", printf -> "print-f", api -> "阿皮"). Plain English words
// (Hello, return, main, int, char) are intentionally absent: TTS reads them as
// English and narration stays natural. Matching is whole-token, case-insensitive.
export const CODE_TOKENS = new Set([
  'argc', 'argv', 'printf', 'scanf', 'sprintf', 'snprintf', 'fprintf', 'stdio', 'stdin', 'stdout', 'stderr',
  'malloc', 'calloc', 'realloc', 'sizeof', 'typedef', 'uint', 'int8', 'int16', 'int32', 'int64', 'uint8',
  'uint16', 'uint32', 'uint64', 'ascii', 'utf', 'utf8', 'utf16', 'api', 'cpu', 'gpu', 'usb', 'url', 'uri',
  'html', 'css', 'json', 'xml', 'yaml', 'http', 'https', 'tcp', 'udp', 'dns', 'ssh', 'sql', 'cli', 'gui',
  'sdk', 'ide', 'exe', 'dll', 'elf', 'png', 'jpg', 'gif', 'pdf', 'mp3', 'mp4', 'wav', 'zip', 'src', 'lib',
  'pkg', 'cfg', 'tmp', 'eof', 'null', 'bool', 'rgb', 'rgba', 'sha', 'md5', 'crc', 'svg', 'wasm', 'npm',
]);

export const loadPolyphones = (file = POLYPHONES_FILE) => {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(raw)) throw new Error(`polyphones: ${file} must be a JSON array`);
  const byWord = new Map();
  for (const entry of raw) {
    if (!entry || typeof entry.word !== 'string' || !entry.word) continue;
    const current = byWord.get(entry.word);
    const part = {
      char: String(entry.char ?? ''),
      pinyin: String(entry.pinyin ?? ''),
      severity: entry.severity === 'error' ? 'error' : 'warn',
      hint: String(entry.hint ?? ''),
    };
    if (!current) {
      byWord.set(entry.word, {word: entry.word, parts: [part], severity: part.severity, hint: part.hint});
    } else {
      current.parts.push(part);
      if (part.severity === 'error') current.severity = 'error';
      if (!current.hint && part.hint) current.hint = part.hint;
    }
  }
  return [...byWord.values()];
};

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const uniq = (items) => [...new Set(items)];

/**
 * Check narration.json lines for TTS-read and subtitle rules.
 * Returns {errors, warnings} (arrays of strings, each prefixed with the cue id).
 * `polyphones` defaults to scripts/polyphones.json.
 */
export const checkSpeech = (narration, options = {}) => {
  const errors = [];
  const warnings = [];
  // Structured copy of warnings that need an explicit decision record
  // (pronunciation warnings must be locked/justified in speech-decisions.json).
  const warningItems = [];
  const err = (m) => errors.push(m);
  const warn = (m) => warnings.push(m);
  const polyphones = options.polyphones ?? loadPolyphones(options.polyphonesFile || POLYPHONES_FILE);
  const sorted = [...polyphones].sort((a, b) => b.word.length - a.word.length);
  const polyRe = sorted.length ? new RegExp(sorted.map((p) => escapeRe(p.word)).join('|'), 'g') : null;
  const polyByWord = new Map(sorted.map((p) => [p.word, p]));

  if (!Array.isArray(narration)) {
    err('narration: must be an array');
    return {errors, warnings, warningItems};
  }

  for (const [i, ln] of narration.entries()) {
    if (!ln || typeof ln !== 'object') {
      err(`narration[${i}]: not an object`);
      continue;
    }
    const id = ln.id || `#${i}`;
    const text = String(ln.text ?? '');
    const read = String(ln.read ?? '');
    if (!read.trim()) continue;

    const textParts = text.split('|');
    const readParts = read.split('|');
    if (textParts.length !== readParts.length) {
      err(`${id}: '|' count differs between text (${textParts.length}) and read (${readParts.length}); | splits the line into sequential subtitle cues, so both must split identically`);
    }

    // ---- pronunciation / TTS-read checks on `read` --------------------------
    const readFlat = read.replace(/\|/g, '');

    if (polyRe) {
      polyRe.lastIndex = 0;
      for (const m of readFlat.matchAll(polyRe)) {
        const item = polyByWord.get(m[0]);
        if (!item) continue;
        const readings = item.parts.map((p) => `${p.char}(${p.pinyin})`).join('、');
        const msg = `${id}: 多音字词「${item.word}」在 read 中仍用原字；期望读音 ${readings}。${item.hint ? item.hint + '。' : ''}改法：把 read 中该多音字换成同音字锁定，或把 read 改写成不含该词的口播表达（text 保持正确写法，read 只用于配音）。`;
        if (item.severity === 'error') err(msg);
        else {
          warn(msg);
          warningItems.push({id, kind: 'polyphone', word: item.word, message: msg});
        }
      }
    }

    for (const m of readFlat.matchAll(/(?<![A-Za-z0-9_])[A-Z]{2,}(?![A-Za-z0-9_])/g)) {
      const token = m[0];
      err(`${id}: read 中「${token}」是连续大写缩写；按规则逐字母分写为「${token.split('').join(' ')}」（或写明确的中文读法），避免 TTS 当单词读。`);
    }
    for (const m of readFlat.matchAll(/[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z0-9]+)+/g)) {
      err(`${id}: read 中「${m[0]}」是带点英文术语；按规则拆读（如 stdio.h → S T D I O 点 H），避免 TTS 误读。`);
    }
    for (const m of readFlat.matchAll(/[A-Za-z][A-Za-z0-9_]*/g)) {
      const token = m[0];
      if (token.length < 2) continue;
      if (readFlat[m.index - 1] === '.' || readFlat[m.index + token.length] === '.') continue;
      if (/^[A-Z]{2,}$/.test(token)) continue; // handled by the acronym rule above
      const identifierLike = /[0-9_]/.test(token) || /[A-Z]/.test(token.slice(1));
      if (identifierLike) {
        err(`${id}: read 中「${token}」是代码标识符/混合大小写英文；按规则逐字母分写为「${token.split('').join(' ')}」或写明确的中文读法，避免 TTS 当单词读。`);
      } else if (CODE_TOKENS.has(token.toLowerCase())) {
        err(`${id}: read 中「${token}」是会被 TTS 当单词误读的英文标识符/小写缩写；按规则逐字母分写为「${token.split('').join(' ')}」或写明确的中文读法。`);
      }
    }
    const digitHits = uniq([...readFlat.matchAll(/\d/g)].map((m) => m[0]));
    if (digitHits.length) {
      err(`${id}: read 中仍有阿拉伯数字「${digitHits.join('')}」；按规则写成中文读法（如 13.3 → 十三点三、4 → 四）。`);
    }
    const symbolHits = uniq([...readFlat.matchAll(/[%#*&+=<>_[\]{}^~\\@$]/g)].map((m) => m[0]));
    if (symbolHits.length) {
      err(`${id}: read 中仍有未转写符号「${symbolHits.join(' ')}」；按规则写成中文读法（如 %d → 百分号 d、char * → char 星号、[] → 方括号）。`);
    }
    for (const [si, part] of readParts.entries()) {
      if (!part.trim()) err(`${id}: read 第 ${si + 1} 段为空`);
    }

    // ---- subtitle checks on `text` -----------------------------------------
    // `|` produces sequential cues (timeline.py), not two on-screen lines.
    if (textParts.length > 2) warn(`${id}: 一句拆成 ${textParts.length} 条顺序字幕 cue；确认不会切得过碎，必要时合并或改写。`);
    for (const [si, part] of textParts.entries()) {
      if (!part.trim()) {
        err(`${id}: 字幕第 ${si + 1} 段为空`);
        continue;
      }
      if (part !== part.trim()) warn(`${id}: 字幕第 ${si + 1} 段首尾有空格`);
      if (/^[，。、；：？！）】》」』,.!?;:）]/.test(part)) {
        err(`${id}: 字幕第 ${si + 1} 段以标点开头：「${part.slice(0, 12)}」；把标点放回上一段或删除。`);
      }
      if (si > 0) {
        const prev = textParts[si - 1];
        if (!/[，。、；：？！,.!?;:\s]$/.test(prev) && /^[\u4e00-\u9fffA-Za-z0-9]/.test(part)) {
          warn(`${id}: 字幕 cue 切点不在标点/停顿后（「${prev.slice(-6)}」|「${part.slice(0, 6)}」）；尽量在语义停顿处切分。`);
        }
      }
      for (const m of part.matchAll(/([\u4e00-\u9fff])[,?!:;]/g)) {
        err(`${id}: 字幕中文句中使用了半角标点「${m[2] ?? m[0].slice(-1)}」：「${part.slice(0, 18)}」；改用全角标点。`);
      }
      for (const m of part.matchAll(/([\u4e00-\u9fff])\.(?!\d)/g)) {
        err(`${id}: 字幕中文句后使用了半角句点：「${part.slice(0, 18)}」；改用「。」。`);
      }
      for (const m of part.matchAll(/([A-Za-z0-9])([\u4e00-\u9fff])/g)) {
        warn(`${id}: 中英文/数字与汉字之间缺空格：「${m[0]}」；建议写作「${m[1]} ${m[2]}」。`);
      }
      for (const m of part.matchAll(/([\u4e00-\u9fff])([A-Za-z0-9])/g)) {
        warn(`${id}: 汉字与中英文/数字之间缺空格：「${m[0]}」；建议写作「${m[1]} ${m[2]}」。`);
      }
    }
    if (text && text.includes('|')) {
      // Split cues are timed by word boundaries; each side must have spoken text.
      for (const [si, part] of readParts.entries()) {
        const t = textParts[si] ?? '';
        if (t.trim() && !part.trim()) err(`${id}: 字幕第 ${si + 1} 段没有对应 read 文本`);
      }
    }
  }
  return {errors, warnings, warningItems};
};

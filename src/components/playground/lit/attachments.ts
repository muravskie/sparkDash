import type {Attachment, Message} from './types';

/** Saved history does not store image bytes. The stream route accepts a large JSON body; file size is not capped here. */
export const MAX_ATTACHMENTS = 8;

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const TEXT_TYPES = new Set([
  'application/json', 'application/xml', 'application/javascript', 'application/x-javascript',
  'application/yaml', 'application/x-yaml', 'application/sql', 'application/toml',
  'application/x-sh', 'application/x-httpd-php', 'image/svg+xml',
]);
const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'csv', 'json', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py',
  'html', 'htm', 'css', 'sh', 'yaml', 'yml', 'xml', 'log', 'svg', 'toml', 'ini', 'conf',
  'sql', 'rs', 'go', 'java', 'c', 'h', 'cpp', 'hpp', 'rb', 'php', 'swift', 'kt', 'vue',
]);
const IMAGE_EXTENSIONS: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
};

export type {Attachment};

export function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function safeFileName(name: string): string {
  const cleaned = name.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180);
  return cleaned || 'file';
}

function extension(name: string): string {
  const base = name.split(/[/\\]/).pop() || '';
  const dot = base.lastIndexOf('.');
  return dot >= 0 ? base.slice(dot + 1).toLowerCase() : '';
}

function mediaTypeOf(file: File): string {
  const declared = file.type.toLowerCase();
  if (declared === 'image/jpg') return 'image/jpeg';
  if (declared && declared !== 'application/octet-stream') return declared;
  return IMAGE_EXTENSIONS[extension(file.name)] || (TEXT_EXTENSIONS.has(extension(file.name)) ? 'text/plain' : declared || 'application/octet-stream');
}

function textMedia(mediaType: string, name: string): boolean {
  return mediaType.startsWith('text/') || TEXT_TYPES.has(mediaType) || TEXT_EXTENSIONS.has(extension(name));
}

function readDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string' && reader.result.includes(',')) resolve(reader.result);
      else reject(new Error(`${safeFileName(file.name)} could not be read`));
    };
    reader.onerror = () => reject(new Error(`${safeFileName(file.name)} could not be read`));
    reader.readAsDataURL(file);
  });
}

function typedDataUrl(dataUrl: string, mediaType: string): string {
  const encoded = dataUrl.slice(dataUrl.indexOf(',') + 1);
  return `data:${mediaType};base64,${encoded}`;
}

/** Read one local file into an attachment the chat request can carry. */
export async function readAttachment(file: File): Promise<Attachment> {
  const name = safeFileName(file.name);
  const mediaType = mediaTypeOf(file);
  if (IMAGE_TYPES.has(mediaType)) {
    return {name, mediaType, bytes: file.size, kind: 'image', url: typedDataUrl(await readDataUrl(file), mediaType)};
  }
  if (textMedia(mediaType, name)) {
    const text = await file.text();
    if (!text.includes('\u0000')) return {name, mediaType: mediaType.startsWith('text/') || TEXT_TYPES.has(mediaType) ? mediaType : 'text/plain', bytes: file.size, kind: 'text', text};
  }
  const url = typedDataUrl(await readDataUrl(file), mediaType);
  return {name, mediaType, bytes: file.size, kind: 'file', url};
}

export function attachmentWithinLimits(current: readonly Attachment[], next: Attachment): string | null {
  if (current.length >= MAX_ATTACHMENTS) return `Attach up to ${MAX_ATTACHMENTS} files`;
  return null;
}

function dataUrlParts(url: string): {mediaType: string; data: string} | null {
  const match = /^data:([a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*);base64,([a-z0-9+/=\s]+)$/i.exec(url.trim());
  if (!match) return null;
  return {mediaType: match[1].toLowerCase(), data: match[2].replace(/\s/g, '')};
}

function decodedBytes(data: string): number {
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor(data.length * 3 / 4) - padding);
}

function imageUrlOf(part: Record<string, unknown>): string {
  const image = part.image_url;
  if (typeof image === 'string') return image.trim();
  if (image && typeof image === 'object' && !Array.isArray(image) && typeof (image as {url?: unknown}).url === 'string') {
    return (image as {url: string}).url.trim();
  }
  return '';
}

function imageAttachment(url: string, label: string): Attachment {
  if (url.startsWith('https://') && url.length <= 2000 && !/\s/.test(url)) {
    const path = url.split('?')[0].split('/').pop() || 'image';
    const mediaType = IMAGE_EXTENSIONS[extension(path)] || 'image/*';
    return {name: safeFileName(decodeURIComponent(path)), mediaType, bytes: 0, kind: 'image', url};
  }
  const parsed = dataUrlParts(url);
  if (!parsed || !IMAGE_TYPES.has(parsed.mediaType === 'image/jpg' ? 'image/jpeg' : parsed.mediaType)) {
    throw new Error(`${label}: images must be a data URL or an https URL`);
  }
  const mediaType = parsed.mediaType === 'image/jpg' ? 'image/jpeg' : parsed.mediaType;
  const bytes = decodedBytes(parsed.data);
  const ext = mediaType.split('/')[1] || 'img';
  return {name: `image.${ext}`, mediaType, bytes, kind: 'image', url: `data:${mediaType};base64,${parsed.data}`};
}

function fileAttachment(value: unknown, label: string): Attachment {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label}: file part is missing file data`);
  const row = value as {filename?: unknown; file_data?: unknown};
  const parsed = typeof row.file_data === 'string' ? dataUrlParts(row.file_data) : null;
  if (!parsed) throw new Error(`${label}: file data must be a base64 data URL`);
  const bytes = decodedBytes(parsed.data);
  const name = safeFileName(typeof row.filename === 'string' ? row.filename : 'file');
  if (IMAGE_TYPES.has(parsed.mediaType)) return imageAttachment(`data:${parsed.mediaType};base64,${parsed.data}`, label);
  if (parsed.mediaType.startsWith('text/') || TEXT_TYPES.has(parsed.mediaType)) {
    let text = '';
    try {
      const binary = Uint8Array.from(atob(parsed.data), char => char.charCodeAt(0));
      text = new TextDecoder().decode(binary);
    } catch {throw new Error(`${label}: file data is not valid base64`);}
    if (!text.includes('\u0000')) return {name, mediaType: parsed.mediaType, bytes, kind: 'text', text};
  }
  return {name, mediaType: parsed.mediaType, bytes, kind: 'file', url: `data:${parsed.mediaType};base64,${parsed.data}`};
}

/** Turn an imported content array into prompt text plus attachments. */
export function messageFromParts(parts: unknown[], label: string): {content: string; attachments: Attachment[]} {
  const texts: string[] = [];
  const attachments: Attachment[] = [];
  for (const part of parts) {
    if (!part || typeof part !== 'object' || Array.isArray(part)) throw new Error(`${label}: unsupported content part`);
    const row = part as Record<string, unknown>;
    if (row.type === 'text') {
      if (typeof row.text !== 'string') throw new Error(`${label}: text part must be a string`);
      if (row.text) texts.push(row.text);
      continue;
    }
    if (row.type === 'image_url') {
      attachments.push(imageAttachment(imageUrlOf(row), label));
      continue;
    }
    if (row.type === 'file') {
      attachments.push(fileAttachment(row.file, label));
      continue;
    }
    throw new Error(`${label}: unsupported content part`);
  }
  if (attachments.length > MAX_ATTACHMENTS) throw new Error(`${label}: attach up to ${MAX_ATTACHMENTS} files`);
  return {content: texts.join('\n\n'), attachments};
}

export function validAttachment(value: unknown): value is Attachment {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const file = value as Attachment;
  if (typeof file.name !== 'string' || !file.name || file.name.length > 180) return false;
  if (typeof file.mediaType !== 'string' || !file.mediaType || file.mediaType.length > 120) return false;
  if (!Number.isSafeInteger(file.bytes) || file.bytes < 0) return false;
  if (file.kind === 'text') return file.omitted == null && typeof file.text === 'string' && !file.text.includes('\u0000');
  if (file.kind !== 'image' && file.kind !== 'file') return false;
  if (file.omitted === true) return file.kind === 'image' && file.url == null;
  if (file.omitted != null) return false;
  if (typeof file.url !== 'string' || !file.url) return false;
  if (file.url.startsWith('https://')) return file.kind === 'image' && file.url.length <= 2000;
  return file.url.startsWith(`data:${file.mediaType};base64,`);
}

export function validAttachments(value: unknown): boolean {
  if (value == null) return true;
  return Array.isArray(value) && value.length <= MAX_ATTACHMENTS && value.every(validAttachment);
}

/** OpenAI chat content. Text stays a string until a file is attached. */
/** Drop image bytes before browser history is written. The live message is left unchanged. */
export function messagesForHistory(messages: Message[]): Message[] {
  return messages.map(message => {
    if (!message.attachments?.some(file => file.kind === 'image' && !file.omitted)) return message;
    return {...message, attachments: message.attachments.map(file => file.kind === 'image' ? imageForHistory(file) : file)};
  });
}

function imageForHistory(file: Attachment): Attachment {
  if (file.omitted) return file;
  const {url: _url, ...rest} = file;
  return {...rest, omitted: true};
}

/** Replace image parts in a saved replay body so the data URL is not stored. */
export function requestForHistory(request: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(request.messages)) return request;
  return {...request, messages: request.messages.map(message => {
    if (!message || typeof message !== 'object' || !Array.isArray((message as {content?: unknown}).content)) return message;
    const content = (message as {content: unknown[]}).content.map(part => {
      if (!part || typeof part !== 'object' || (part as {type?: unknown}).type !== 'image_url') return part;
      return {type: 'text', text: '[image omitted from saved history]'};
    });
    return {...message, content};
  })};
}

export function wireMessageContent(message: Pick<Message, 'content' | 'attachments'>): string | object[] {
  const files = (message.attachments || []).filter(file => validAttachment(file) && !file.omitted);
  if (!files.length) return message.content;
  const parts: object[] = [];
  if (message.content) parts.push({type: 'text', text: message.content});
  for (const file of files) {
    if (file.kind === 'text') parts.push({type: 'text', text: `File ${file.name}:\n${file.text ?? ''}`});
    else if (file.kind === 'image' && file.url) parts.push({type: 'image_url', image_url: {url: file.url}});
    else if (file.url) parts.push({type: 'file', file: {filename: file.name, file_data: file.url}});
  }
  return parts.length ? parts : message.content;
}

/** Text used to estimate prompt tokens. Image and binary bytes are not counted as text. */
export function attachmentPromptText(files: readonly Attachment[] | undefined): string {
  if (!files?.length) return '';
  return files.map(file => file.kind === 'text' ? `File ${file.name}:\n${file.text ?? ''}` : `[${file.kind} ${file.name}]`).join('\n');
}

export function messageTitle(message: Pick<Message, 'content' | 'attachments'>): string {
  const text = message.content.replace(/\s+/g, ' ').trim();
  if (text) return text.slice(0, 60);
  return message.attachments?.[0]?.name.slice(0, 60) || '';
}

function fileNameFromTextPart(text: string): string {
  const match = /^File (.+):\n/.exec(text);
  return match ? safeFileName(match[1]) : '';
}

/** Title for a saved user turn, including a file-only prompt whose text is empty. */
export function promptLabelFromMessage(message: Pick<Message, 'content' | 'attachments'> | null | undefined, requestContent?: unknown): string {
  if (message) {
    const title = messageTitle(message);
    if (title) return title;
  }
  if (typeof requestContent === 'string') return messageTitle({content: requestContent});
  if (!Array.isArray(requestContent)) return '';
  const texts: string[] = [];
  const names: string[] = [];
  for (const part of requestContent) {
    if (!part || typeof part !== 'object' || Array.isArray(part)) continue;
    const row = part as Record<string, unknown>;
    if (row.type === 'text' && typeof row.text === 'string') {
      const fileName = fileNameFromTextPart(row.text);
      if (fileName) names.push(fileName);
      else if (row.text && row.text !== '[image omitted from saved history]') texts.push(row.text);
      continue;
    }
    if (row.type === 'file' && row.file && typeof row.file === 'object' && !Array.isArray(row.file)) {
      const filename = (row.file as {filename?: unknown}).filename;
      if (typeof filename === 'string' && filename.trim()) names.push(safeFileName(filename));
    }
  }
  return messageTitle({content: texts.join('\n\n'), attachments: names.map(name => ({name, mediaType: '', bytes: 0, kind: 'file'}))});
}

/** Hide base64 payloads in the request inspector. The sent request keeps them. */
export function redactRequest(value: unknown): unknown {
  if (typeof value === 'string' && value.startsWith('data:') && value.length > 96) {
    const type = value.slice(5, value.indexOf(';')) || 'file';
    return `data:${type};base64,… (${value.length.toLocaleString()} characters)`;
  }
  if (Array.isArray(value)) return value.map(redactRequest);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactRequest(item)]));
  }
  return value;
}

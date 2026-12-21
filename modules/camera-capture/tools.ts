import { tool, widget, mapLimit } from "@opzero/mcp-runtime";
import { z } from "zod";
import cameraHtml from "./part-1.html";
const VERSION = '0.1.0';
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const INLINE_PUT_BYTES = 2 * 1024 * 1024;
const VIEW_BUDGET_BYTES = 3 * 1024 * 1024;
const MAX_BATCH = 24;
const GALLERY_LIMIT = 24;
const DEFAULT_ALBUM = 'inbox';
const Album = z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,39}$/)
    .describe('Album slug: lowercase letters, digits and hyphens, up to 40 characters. Defaults to "inbox".');
const Sha = z.string().regex(/^[a-f0-9]{64}$/).describe('Lowercase hex SHA-256 of the exact bytes that will be uploaded.');
const ImageType = z.enum(['image/jpeg', 'image/png', 'image/webp']);
const PhotoId = z.string().min(6).max(200).describe('Photo id: the file_... handle returned by finalize_upload, put_photo_inline or list_photos.');
const Thumb = z
    .string()
    .max(60000)
    .regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/)
    .describe('Optional small JPEG data URL (about 160 px) for the widget gallery. Agents can omit it.');
const Caption = z.string().max(200);
const Source = z.enum(['widget', 'agent', 'other']);
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const read = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
function requireUser(ctx: any) {
    if (!ctx.user)
        throw new Error('Authentication required');
}
function result(data: any, text: string, meta?: any) {
    return {
        content: [{ type: 'text' as const, text: text + '\n' + JSON.stringify(data) }],
        structuredContent: data,
        ...(meta ? { _meta: meta } : {}),
    };
}
function errText(e: any) {
    return String(e?.message || e || 'Unknown error').slice(0, 300);
}
function stamp() {
    return new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
}
function photoPath(album: string, sha: string, contentType: string) {
    return 'photos/' + album + '/' + stamp() + '-' + sha.slice(0, 8) + '.' + (EXT[contentType] || 'bin');
}
function stemKey(path: string) {
    return path.replace(/^photos\//, '').replace(/\.[a-z0-9]+$/, '');
}
function toPhoto(f: any) {
    const m = f.metadata || {};
    const parts = String(f.path).split('/');
    return {
        photo_id: f.fileId,
        album: m.album || parts[1] || DEFAULT_ALBUM,
        caption: m.caption ?? null,
        width: m.width ?? null,
        height: m.height ?? null,
        size: f.size,
        content_type: f.contentType,
        source: m.source ?? null,
        created_at: new Date(f.createdAt).toISOString(),
        path: f.path,
    };
}
function toBase64(bytes: Uint8Array) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000)
        s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
}
function sniff(b: Uint8Array): string | null {
    if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)
        return 'image/jpeg';
    if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47)
        return 'image/png';
    if (b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50)
        return 'image/webp';
    return null;
}
async function sha256Hex(bytes: Uint8Array) {
    const raw = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(raw)).map((x) => x.toString(16).padStart(2, '0')).join('');
}
async function saveThumb(ctx: any, path: string, thumb?: string) {
    if (!thumb)
        return;
    try {
        await ctx.storage.set('thumb:' + stemKey(path), thumb);
    }
    catch {
    }
}
async function gallery(ctx: any, album: string | undefined, limit: number, after?: string, withThumbs?: boolean) {
    const prefix = 'photos/' + (album ? album + '/' : '');
    const r = await ctx.files.list(prefix, { limit, after, reverse: true });
    const files = (r.files || []).filter((f: any) => String(f.contentType).startsWith('image/'));
    const photos = files.map(toPhoto);
    let thumbs: Record<string, string> | undefined;
    if (withThumbs && files.length) {
        thumbs = {};
        try {
            const t = await ctx.storage.list('thumb:' + (album ? album + '/' : ''), { values: true, reverse: true, limit: 100 });
            const byStem: Record<string, string> = {};
            for (const e of t.entries || [])
                byStem[e.key.slice('thumb:'.length)] = e.value;
            for (const f of files) {
                const v = byStem[stemKey(f.path)];
                if (v)
                    thumbs[f.fileId] = v;
            }
        }
        catch {
            thumbs = {};
        }
    }
    return { photos, cursor: r.cursor ?? null, complete: r.complete !== false, thumbs };
}
const camera = widget({
    name: 'camera',
    title: 'Camera Capture',
    description: 'Capture or choose photos, downscale them on the device, and upload them to a private album.',
    html: cameraHtml,
    fullscreen: true,
    fullscreenButton: false,
    minHeight: 560,
    permissions: { camera: {} },
    csp: { connectDomains: ['https://*.r2.cloudflarestorage.com'], resourceDomains: [] },
});
export const tools = [tool({
        name: 'open_camera',
        title: 'Open camera',
        description: 'Open the Camera Capture widget so the user can capture or choose photos and upload them to a private album. The widget downscales on the device, strips EXIF (including GPS), and bakes in rotation. When the user presses Send, a chat message lists the new photo_ids; look at them with get_photo. Use shots to guide a capture sequence: each entry becomes a tappable label that captions the next photo.',
        input: z.object({
            album: Album.optional(),
            instructions: z.string().max(300).optional().describe('One or two sentences shown to the user above the viewfinder.'),
            shots: z.array(z.string().min(1).max(40)).max(12).optional().describe('Optional shot list, e.g. ["VIN plate", "Odometer", "Front left"].'),
            max_edge: z
                .union([z.literal(1568), z.literal(2048), z.literal(2560)])
                .optional()
                .describe('Longest edge in pixels after downscaling. 1568 suits general vision; use 2560 when small text must stay legible.'),
        }),
        annotations: read,
        widget: camera,
        handler: async ({ album, instructions, shots, max_edge }, ctx) => {
            requireUser(ctx);
            const a = album || DEFAULT_ALBUM;
            const g = await gallery(ctx, a, GALLERY_LIMIT, undefined, true);
            const data = {
                action: 'open',
                version: VERSION,
                album: a,
                instructions: instructions || null,
                shots: shots || [],
                max_edge: max_edge || 1568,
                photos: g.photos,
                limits: { inline_bytes: INLINE_PUT_BYTES, max_batch: MAX_BATCH, max_upload_bytes: MAX_UPLOAD_BYTES },
            };
            return result(data, 'Camera Capture opened on album "' + a + '" (' + g.photos.length + ' recent photos). The user captures in the widget; you will get a chat message with photo_ids when they press Send. View them with get_photo.', { thumbs: g.thumbs || {} });
        },
    }),
    tool({
        name: 'prepare_upload',
        title: 'Prepare photo upload',
        description: 'Stage one or more photos for upload and get a presigned PUT per photo. For each item declare the exact byte size and lowercase hex SHA-256 of the file. Then PUT the raw bytes to url with the returned headers verbatim (for example: curl -sS -X PUT -H "name: value" --data-binary @photo.jpg "<url>"), and call finalize_upload with the upload_ids. Bytes never pass through a tool call. Before uploading, prefer to downscale to about 1568 px on the long edge (2560 when small text matters), convert HEIC to JPEG, apply EXIF rotation, and strip GPS metadata. Items fail independently.',
        input: z.object({
            album: Album.optional().describe('Default album for items that do not set their own.'),
            items: z
                .array(z.object({
                size: z.number().int().min(1).max(MAX_UPLOAD_BYTES).describe('Exact byte length of the file.'),
                sha256: Sha,
                content_type: ImageType,
                album: Album.optional(),
                caption: Caption.optional(),
                width: z.number().int().min(1).max(20000).optional(),
                height: z.number().int().min(1).max(20000).optional(),
                filename: z.string().max(120).optional().describe('Original file name, kept as metadata only.'),
                source: Source.optional().describe('Who is uploading. Agents pass "agent".'),
            }))
                .min(1)
                .max(MAX_BATCH),
        }),
        annotations: write,
        handler: async ({ album, items }, ctx) => {
            requireUser(ctx);
            const uploads = await mapLimit(items, 4, async (it: any, index: number) => {
                try {
                    const a = it.album || album || DEFAULT_ALBUM;
                    const path = photoPath(a, it.sha256, it.content_type);
                    const p = await ctx.files.prepareUpload(path, { size: it.size, sha256: it.sha256 }, {
                        contentType: it.content_type,
                        displayName: it.caption || it.filename || 'photo.' + EXT[it.content_type],
                        metadata: {
                            kind: 'photo',
                            album: a,
                            caption: it.caption ?? null,
                            width: it.width ?? null,
                            height: it.height ?? null,
                            filename: it.filename ?? null,
                            source: it.source || 'other',
                            sha256: it.sha256,
                        },
                    });
                    return {
                        index,
                        ok: true,
                        upload_id: p.uploadId,
                        url: p.url,
                        method: p.method,
                        headers: p.headers,
                        expires_at: p.expiresAt,
                        photo_id: p.fileId,
                        album: a,
                        path: p.path,
                    };
                }
                catch (e) {
                    return { index, ok: false, error: errText(e) };
                }
            });
            const okCount = uploads.filter((u: any) => u.ok).length;
            return result({ uploads, prepared: okCount, failed: uploads.length - okCount }, 'Prepared ' + okCount + ' of ' + uploads.length + ' uploads. PUT each file to its url with its headers, then call finalize_upload.');
        },
    }),
    tool({
        name: 'finalize_upload',
        title: 'Finalize photo upload',
        description: 'Verify staged uploads against the size and SHA-256 declared at prepare_upload and commit them as photos. Nothing exists as a photo until this succeeds. Items fail independently, so retry only the failed upload_ids. Returns each photo with its photo_id.',
        input: z.object({
            uploads: z
                .array(z.object({ upload_id: z.string().min(1).max(64), thumbnail: Thumb.optional() }))
                .min(1)
                .max(MAX_BATCH),
        }),
        annotations: write,
        handler: async ({ uploads }, ctx) => {
            requireUser(ctx);
            const results = await mapLimit(uploads, 4, async (u: any) => {
                try {
                    const file = await ctx.files.finalizeUpload(u.upload_id);
                    await saveThumb(ctx, file.path, u.thumbnail);
                    return { upload_id: u.upload_id, ok: true, photo: toPhoto(file) };
                }
                catch (e) {
                    return { upload_id: u.upload_id, ok: false, error: errText(e) };
                }
            });
            const okCount = results.filter((r: any) => r.ok).length;
            return result({ results, saved: okCount, failed: results.length - okCount }, 'Saved ' + okCount + ' of ' + results.length + ' photos.');
        },
    }),
    tool({
        name: 'put_photo_inline',
        title: 'Store a small photo inline',
        description: 'Store one small photo (up to 2 MiB decoded) from base64 or a data URL. This exists for the camera widget when its host blocks direct uploads. Agents should use prepare_upload and finalize_upload instead: writing base64 into a tool argument is impractical for real photos.',
        input: z.object({
            data: z.string().min(16).max(2800000).describe('Base64 image bytes, or a data:image/...;base64, URL.'),
            album: Album.optional(),
            caption: Caption.optional(),
            width: z.number().int().min(1).max(20000).optional(),
            height: z.number().int().min(1).max(20000).optional(),
            thumbnail: Thumb.optional(),
            source: Source.optional(),
        }),
        annotations: write,
        handler: async ({ data, album, caption, width, height, thumbnail, source }, ctx) => {
            requireUser(ctx);
            const b64 = data.replace(/^data:[^;,]+;base64,/, '');
            let bin: string;
            try {
                bin = atob(b64);
            }
            catch {
                throw new Error('Invalid base64 image data');
            }
            if (bin.length > INLINE_PUT_BYTES)
                throw new Error('Image exceeds the 2 MiB inline limit; use prepare_upload');
            const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++)
                bytes[i] = bin.charCodeAt(i);
            const contentType = sniff(bytes);
            if (!contentType)
                throw new Error('Only JPEG, PNG or WebP images are accepted');
            const sha = await sha256Hex(bytes);
            const a = album || DEFAULT_ALBUM;
            const file = await ctx.files.put(photoPath(a, sha, contentType), bytes, {
                contentType,
                displayName: caption || 'photo.' + EXT[contentType],
                metadata: {
                    kind: 'photo',
                    album: a,
                    caption: caption ?? null,
                    width: width ?? null,
                    height: height ?? null,
                    filename: null,
                    source: source || 'other',
                    sha256: sha,
                },
            });
            await saveThumb(ctx, file.path, thumbnail);
            return result({ photo: toPhoto(file) }, 'Saved photo ' + file.fileId);
        },
    }),
    tool({
        name: 'list_photos',
        title: 'List photos',
        description: 'List stored photos, newest first, as metadata only: photo_id, album, caption, dimensions, size and time. No image bytes. Filter by album, page with the returned cursor. Pass a photo_id to get_photo to actually look at one.',
        input: z.object({
            album: Album.optional(),
            limit: z.number().int().min(1).max(100).optional().describe('Page size, default 24.'),
            after: z.string().max(512).optional().describe('Cursor from the previous page.'),
            include_thumbs: z.boolean().optional().describe('Widget use: also return gallery thumbnails in result _meta. Not visible to the model.'),
        }),
        annotations: read,
        handler: async ({ album, limit, after, include_thumbs }, ctx) => {
            requireUser(ctx);
            const g = await gallery(ctx, album, limit || GALLERY_LIMIT, after, !!include_thumbs);
            return result({ album: album || null, photos: g.photos, cursor: g.cursor, complete: g.complete }, g.photos.length + ' photos' + (g.complete ? '' : ' (more available; pass cursor as after)'), include_thumbs ? { thumbs: g.thumbs || {} } : undefined);
        },
    }),
    tool({
        name: 'get_photo',
        title: 'Look at photos',
        description: 'Look at one to four photos. Returns each as MCP image content so you can actually see it, preceded by a text line with its photo_id, caption and dimensions. The combined image budget is about 3 MB; a photo over the remaining budget comes back as a short-lived download link instead of pixels. Images stay in conversation history, so pull the shots you need rather than everything.',
        input: z.object({ photo_ids: z.array(PhotoId).min(1).max(4) }),
        annotations: read,
        handler: async ({ photo_ids }, ctx) => {
            requireUser(ctx);
            const content: any[] = [];
            let budget = VIEW_BUDGET_BYTES;
            let shown = 0;
            for (const id of photo_ids) {
                try {
                    const file = await ctx.files.resolve(id);
                    if (!file) {
                        content.push({ type: 'text', text: 'Photo ' + id + ': not found.' });
                        continue;
                    }
                    const p = toPhoto(file);
                    const label = 'Photo ' + p.photo_id + ' | album ' + p.album + (p.caption ? ' | ' + p.caption : '') +
                        (p.width && p.height ? ' | ' + p.width + 'x' + p.height : '') + ' | ' + p.size + ' bytes | ' + p.created_at;
                    if (!String(file.contentType).startsWith('image/')) {
                        content.push({ type: 'text', text: label + ' | not an image (' + file.contentType + ').' });
                        continue;
                    }
                    if (file.size <= budget) {
                        const got = await ctx.files.getByHandle(id);
                        if (got) {
                            budget -= file.size;
                            shown += 1;
                            content.push({ type: 'text', text: label });
                            content.push({ type: 'image', data: toBase64(got.bytes), mimeType: file.contentType });
                            continue;
                        }
                    }
                    let link = '';
                    try {
                        const d = await ctx.files.downloadUrl({ handle: id });
                        link = ' Download (expires ' + d.expiresAt + '): ' + d.url;
                    }
                    catch {
                        link = '';
                    }
                    content.push({ type: 'text', text: label + ' | too large to show inline within the image budget.' + link });
                }
                catch (e) {
                    content.push({ type: 'text', text: 'Photo ' + id + ': ' + errText(e) });
                }
            }
            return { content, isError: shown === 0 && photo_ids.length > 0 ? true : undefined };
        },
    })];

export const MAX_ATTACHMENT_BYTES = 500 * 1024 * 1024;
export const MAX_ATTACHMENT_SIZE_LABEL = '500 MiB';
export const MAX_PROFILE_IMAGE_BYTES = 25 * 1024 * 1024;
export const MAX_SAVED_MEDIA_BYTES = 10 * 1024 * 1024;
/** The file types kept as they are; anything else is stored (and offered) as a plain download. */
export const UPLOAD_MIME =
  /^(image\/(png|jpeg|gif|webp)|audio\/(mpeg|ogg|wav|webm|mp4)|video\/(mp4|webm|ogg)|application\/(pdf|zip|octet-stream)|text\/plain)$/;
export const storedMime = (mime: unknown) =>
  typeof mime === 'string' && UPLOAD_MIME.test(mime) ? mime : 'application/octet-stream';

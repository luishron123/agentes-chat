/**
 * Object URLs for blobs (swappable: test DOMs may lack `URL.createObjectURL`). Its own module, so what keeps a pasted
 * picture's thumbnail (useFileDraft, loaded with the composer at start) doesn't pull the file viewer into the first load.
 */
export const objectUrls = {
  create(blob: Blob): string | null {
    return typeof URL.createObjectURL === "function" ? URL.createObjectURL(blob) : null;
  },
  revoke(url: string) {
    if (typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(url);
  },
};

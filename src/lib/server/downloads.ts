// Selections waiting to be downloaded as a zip (id -> guids), kept for 10 minutes.
// `name` (an album's name) becomes the zip's file name.
export const pendingDownloads = new Map<string, { guids: string[]; expires: number; name?: string }>();

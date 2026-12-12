// Selections waiting to be downloaded as a zip (id -> guids), kept for 10 minutes.
export const pendingDownloads = new Map<string, { guids: string[]; expires: number }>();

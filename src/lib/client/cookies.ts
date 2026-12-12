export const getCookie = (name: string): string | undefined =>
    document.cookie
        .split('; ')
        .find(row => row.startsWith(name + '='))?.split('=')[1];

// Persist settings for a year; without max-age these were session cookies and
// were lost whenever the browser was closed.
export const setCookie = (key: string, value: string): void => {
    document.cookie = `${key}=${value}; path=/; max-age=31536000; SameSite=Lax`;
};

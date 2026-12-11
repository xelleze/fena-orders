/** How far the server's clock is ahead of the browser's, from a server timestamp and when it arrived. */
export function clockOffset(serverTime: string, receivedAt: number) {
    return Date.parse(serverTime) - receivedAt;
}

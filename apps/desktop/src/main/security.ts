export function isTrustedSender(senderUrl: string, appUrl: string, mainFrame: boolean): boolean {
  return mainFrame && senderUrl === appUrl
}

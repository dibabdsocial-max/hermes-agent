interface PrimaryWindowLike {
  isDestroyed: () => boolean
  webContents: unknown
}

export function isPrimaryWindowIpcSender(sender: unknown, primaryWindow: PrimaryWindowLike | null): boolean {
  return Boolean(primaryWindow && !primaryWindow.isDestroyed() && sender === primaryWindow.webContents)
}

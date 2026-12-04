export function presentationAckReady({
  allowed,
  dtoReady,
  prosePresented,
  previewsReady,
}: {
  allowed: boolean
  dtoReady: boolean
  prosePresented: boolean
  previewsReady: boolean
}): boolean {
  return allowed && dtoReady && prosePresented && previewsReady
}

export function shouldAnimateEntrance(history?: boolean): boolean {
  return history !== true
}

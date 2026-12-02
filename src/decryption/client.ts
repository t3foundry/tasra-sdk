/** A BLS threshold participant: its identifier and the keeper's network peer. */
export interface BlsPeer {
  /** BLS threshold participant identifier. */
  id: number
  /** Network peer identifier for that participant. */
  peerId: string
}

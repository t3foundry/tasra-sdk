// `KeyRegistry.slotCommits` across registry generations.
//
// A registry from before reveal paths returns four words: (targetEpoch, expiryEpoch, creator, used).
// A path-recording registry appends (frozenAt, path) - six words - and that is the form the
// generated `keyRegistryAbi` now carries. Decoding is length-checked from the front, so:
//   - a reader that needs only the first four words uses `slotCommitsAbi`, which decodes BOTH
//     generations (the two trailing words of a newer registry are ignored);
//   - `slotCommitsWithPathAbi` (equal to the generated form) fails short on an older registry,
//     which is exactly the signal `readCommitPath` uses to answer `legacy`.
// Never read `slotCommits` through `keyRegistryAbi` where an older registry must still work.

/** The four historical `slotCommits` words; decodes on every registry generation. */
export const slotCommitsAbi = [{
  type: 'function', name: 'slotCommits', stateMutability: 'view',
  inputs: [{name: 'commitment', type: 'bytes32'}],
  outputs: [
    {name: 'targetEpoch', type: 'uint64'}, {name: 'expiryEpoch', type: 'uint64'},
    {name: 'creator', type: 'address'}, {name: 'used', type: 'bool'},
  ],
}] as const

/** The six-word `slotCommits` of a path-recording registry; fails to decode on an older one. */
export const slotCommitsWithPathAbi = [{
  type: 'function', name: 'slotCommits', stateMutability: 'view',
  inputs: [{name: 'commitment', type: 'bytes32'}],
  outputs: [
    ...slotCommitsAbi[0].outputs,
    {name: 'frozenAt', type: 'uint48'}, {name: 'path', type: 'uint8'},
  ],
}] as const

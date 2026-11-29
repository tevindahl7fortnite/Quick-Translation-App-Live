// Byte ranges for the pinned Whisper Base encoder. The graph edit slices positional
// embeddings to the actual audio length and exports only the final hidden state.
const upstreamSize = 23200850;
const upstreamHash = '3e345e977b55620a37c0c2b2af0644e019afdfad562dcf71eb929bb7274285f9';
const graphParts = [[0,24],"OoPbhQs=",[29,24177],"CiwKEy9UcmFuc3Bvc2Vfb3V0cHV0XzASDnBvc2l0aW9uX3NoYXBlIgVTaGFwZQpHCg5wb3NpdGlvbl9zaGFwZQoScG9zaXRpb25fdGltZV9heGlzEgxwb3NpdGlvbl9lbmQiBkdhdGhlcioLCgRheGlzGACgAQIKYQoWZW1iZWRfcG9zaXRpb25zLndlaWdodAoOcG9zaXRpb25fc3RhcnQKDHBvc2l0aW9uX2VuZAoNcG9zaXRpb25fYXhpcxITcG9zaXRpb25zX2Zvcl9hdWRpbyIFU2xpY2UKSAoTL1RyYW5zcG9zZV9vdXRwdXRfMAoTcG9zaXRpb25zX2Zvcl9hdWRpbxIPL0FkZF8yX291dHB1dF8wGgYvQWRkXzIiA0FkZA==",[24254,23161817],"KhcIARAHOgEAQg5wb3NpdGlvbl9zdGFydCobCAEQBzoBAUIScG9zaXRpb25fdGltZV9heGlzKhYIARAHOgEAQg1wb3NpdGlvbl9heGlz",[23161817,23161979],[23200813,23200850]];

export async function shortenEncoder(original) {
  if (original.size !== upstreamSize) return;
  const digest = await crypto.subtle.digest('SHA-256', await original.arrayBuffer());
  const fingerprint = Array.from(new Uint8Array(digest), byte =>
    byte.toString(16).padStart(2, '0')).join('');
  if (fingerprint !== upstreamHash) return;
  const parts = graphParts.map(part => Array.isArray(part)
    ? original.slice(...part)
    : Uint8Array.from(atob(part), byte => byte.charCodeAt(0)));
  return new Blob(parts);
}

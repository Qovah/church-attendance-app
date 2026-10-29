/**
 * Save a server-generated file the browser never fetched directly.
 *
 * The PDF arrives as base64 from a server function (so the capability
 * middleware authorises it) rather than from a URL, which means there is no
 * link for the browser to follow — hence the synthesised anchor. The object
 * URL is revoked on the next tick: revoking it synchronously races the click
 * in Safari and the download silently does nothing.
 */
export function saveBase64File(base64: string, filename: string, mimeType: string): void {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)

  const url = URL.createObjectURL(new Blob([bytes], { type: mimeType }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

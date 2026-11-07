/** Quote CSV cells and prevent spreadsheet formula evaluation of member-supplied text. */
export function toCsv(rows: readonly (readonly (string | null)[])[]): string {
  return (
    '\uFEFF' +
    rows
      .map((row) =>
        row
          .map((value) => {
            const text = value ?? ''
            const safe = /^[\s]*[=+@-]|^[\t\r\n]/.test(text) ? `'${text}` : text
            return `"${safe.replaceAll('"', '""')}"`
          })
          .join(','),
      )
      .join('\r\n') +
    '\r\n'
  )
}

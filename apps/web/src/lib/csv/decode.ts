/**
 * AP-FIX-02: the text of an uploaded CSV file. Valid UTF-8 (with or without a byte order mark, which is dropped as
 * before) is read as UTF-8. Anything else is read as Windows-1252, the encoding of a plain "CSV" saved by Excel with a
 * Spanish (or English) Windows locale, so names like "José Peña" and "Íñigo" arrive intact instead of garbled; the
 * caller tells the person how the file was read so they can check the names. Browser and Node both provide these
 * decoders (no dependency).
 */
export type CsvEncoding = 'utf-8' | 'windows-1252';

export function decodeCsvBytes(bytes: ArrayBuffer | Uint8Array): { text: string; encoding: CsvEncoding } {
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'utf-8' };
  } catch {
    return { text: new TextDecoder('windows-1252').decode(bytes), encoding: 'windows-1252' };
  }
}

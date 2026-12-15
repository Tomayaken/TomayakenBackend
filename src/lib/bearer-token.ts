/** `Authorization: Bearer <token>` のトークン。なければ undefined（方式名の大文字小文字は問わない） */
export function bearerToken(header: string | undefined): string | undefined {
  return header?.match(/^Bearer\s+(\S+)\s*$/i)?.[1];
}

export function redact(
  text: string,
  knownSecrets: readonly string[] = [],
): string {
  let result = text

  const secrets = [...knownSecrets]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)

  for (const secret of secrets) {
    result = result.split(secret).join('[REDACTED]')
  }

  return result
}

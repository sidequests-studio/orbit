function desktopBindHost(configuredHost) {
  if (configuredHost === undefined) return '127.0.0.1';
  if (configuredHost !== '127.0.0.1') {
    throw new Error(
      'Orbit desktop serves only 127.0.0.1. For other computers, run the standalone Node server with trusted HTTPS instead of setting NEXUS_HOST on the desktop app.',
    );
  }
  return configuredHost;
}

module.exports = { desktopBindHost };

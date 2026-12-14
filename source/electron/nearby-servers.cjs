const { Bonjour } = require('bonjour-service');
const { normalizeRemoteUrl } = require('./connection.cjs');

function discoveredServer(service) {
  if (service?.type !== 'nexus' || service?.protocol !== 'tcp' || service?.txt?.version !== '1') return null;
  if (typeof service.txt.url !== 'string' || Buffer.byteLength(service.txt.url) > 2048) return null;
  let url;
  try {
    url = normalizeRemoteUrl(service.txt.url);
  } catch {
    return null;
  }
  const name = typeof service.name === 'string' ? service.name.trim() : '';
  if (!name || name.length > 60 || /[\p{Cc}\p{Cf}]/u.test(name)) return null;
  return { name, url };
}

function scanNearbyServers({ onUpdate, onDone, onError, BonjourClass = Bonjour, timeoutMs = 10_000 }) {
  const services = new Map();
  let bonjour;
  let browser;
  let timer;
  let updateTimer;
  let stopped = false;
  let lastPublished;
  const publish = () => {
    const unique = new Map();
    for (const candidate of services.values()) {
      if (!unique.has(candidate.url)) unique.set(candidate.url, candidate);
    }
    const candidates = [...unique.values()];
    const serialized = JSON.stringify(candidates);
    if (serialized === lastPublished) return;
    lastPublished = serialized;
    try {
      onUpdate(candidates);
    } catch (error) {
      onError(error);
    }
  };
  const emit = () => {
    if (stopped || updateTimer) return;
    updateTimer = setTimeout(() => {
      updateTimer = undefined;
      publish();
    }, 150);
  };
  const stop = () => {
    if (stopped) return;
    clearTimeout(updateTimer);
    updateTimer = undefined;
    publish();
    stopped = true;
    clearTimeout(timer);
    browser?.stop();
    bonjour?.destroy();
    onDone();
  };
  try {
    bonjour = new BonjourClass({}, (error) => {
      if (!stopped) {
        onError(error);
        stop();
      }
    });
    browser = bonjour.find({ type: 'nexus', protocol: 'tcp' });
    browser.on('up', (service) => {
      const candidate = discoveredServer(service);
      if (!candidate) return;
      const key = service.fqdn || `${service.name}:${service.port}`;
      if (services.size >= 20 && !services.has(key)) return;
      services.set(key, candidate);
      emit();
    });
    browser.on('txt-update', (service) => {
      const key = service.fqdn || `${service.name}:${service.port}`;
      const candidate = discoveredServer(service);
      if (candidate && (services.has(key) || services.size < 20)) services.set(key, candidate);
      else services.delete(key);
      emit();
    });
    browser.on('down', (service) => {
      services.delete(service.fqdn || `${service.name}:${service.port}`);
      emit();
    });
    for (const service of browser.services || []) {
      const candidate = discoveredServer(service);
      if (!candidate || services.size >= 20) continue;
      services.set(service.fqdn || `${service.name}:${service.port}`, candidate);
    }
    emit();
    timer = setTimeout(stop, timeoutMs);
    return { stop };
  } catch (error) {
    stop();
    throw error;
  }
}

module.exports = { discoveredServer, scanNearbyServers };

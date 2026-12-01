function isPrivateIpv4(ip: string) {
  return /^192\.168\.1\.\d{1,3}$/.test(ip) ||
    /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ip) ||
    /^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(ip);
}

export async function detectClientLanIp(): Promise<string | null> {
  if (typeof window === 'undefined' || typeof RTCPeerConnection === 'undefined') return null;
  if (isPrivateIpv4(window.location.hostname) || window.location.hostname === 'localhost') {
    return window.location.hostname;
  }

  return new Promise((resolve) => {
    const connection = new RTCPeerConnection({ iceServers: [] });
    let settled = false;
    const timeout = window.setTimeout(() => {
      cleanup(null);
    }, 1500);

    const cleanup = (value: string | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      connection.onicecandidate = null;
      try {
        connection.close();
      } catch {
        // Ignore close issues.
      }
      resolve(value);
    };

    connection.createDataChannel('wave-local-check');
    connection.onicecandidate = (event) => {
      const candidate = event.candidate?.candidate;
      if (!candidate) return;
      const match = candidate.match(/(\d{1,3}(?:\.\d{1,3}){3})/);
      const ip = match?.[1] ?? null;
      if (ip && isPrivateIpv4(ip)) {
        cleanup(ip);
      }
    };

    connection
      .createOffer()
      .then((offer) => connection.setLocalDescription(offer))
      .catch(() => cleanup(null));
  });
}

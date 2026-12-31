declare global {
  interface Navigator {
    readonly userAgentData?: { readonly mobile: boolean };
  }
}

function refusesHtml() {
  const parser = new DOMParser();
  try {
    parser.parseFromString("", "text/html");
    return false;
  } catch (error) {
    return error instanceof TypeError;
  }
}

async function refusesPeers() {
  const { promise, resolve } = Promise.withResolvers<boolean>();
  const fail = () => resolve(false);
  const peer = new RTCPeerConnection();
  try {
    setTimeout(() => setTimeout(fail), 3000);
    peer.addEventListener("iceconnectionstatechange", () => {
      if (peer.iceConnectionState === "failed") resolve(true);
    });
    peer.addEventListener("icecandidate", ({ candidate }) => {
      if (candidate !== null) fail();
    });
    peer.createDataChannel("x");
    peer
      .createOffer()
      .then((offer) => peer.setLocalDescription(offer))
      .catch(fail);
    return await promise;
  } finally {
    peer.close();
  }
}

export async function isSafe(): Promise<boolean> {
  try {
    if (
      !window.crossOriginIsolated ||
      window !== window.top ||
      navigator.userAgentData?.mobile !== false ||
      !refusesHtml()
    )
      return false;
    return await refusesPeers();
  } catch {
    return false;
  }
}

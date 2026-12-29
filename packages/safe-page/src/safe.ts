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
  const blocked = Promise.withResolvers<boolean>();
  const unsafe = Promise.withResolvers<boolean>();
  const fail = () => unsafe.resolve(false);
  const peer = new RTCPeerConnection();
  const timer = setTimeout(fail, 3000);
  try {
    peer.addEventListener("iceconnectionstatechange", () => {
      if (peer.iceConnectionState === "failed") blocked.resolve(true);
    });
    peer.addEventListener("icecandidate", ({ candidate }) => {
      if (candidate !== null) fail();
    });
    peer.addEventListener("icecandidateerror", fail);
    peer.createDataChannel("x");
    const check = peer
      .createOffer()
      .then((offer) => peer.setLocalDescription(offer))
      .then(() => blocked.promise);
    return await Promise.race([check, unsafe.promise]);
  } finally {
    clearTimeout(timer);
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

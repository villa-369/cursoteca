// SOLO PARA TESTS. Sustituye el audio de la pestaña por un oscilador de 440 Hz.
(() => {
  navigator.mediaDevices.getUserMedia = async (constraints) => {
    const id = constraints?.audio?.mandatory?.chromeMediaSourceId || "";
    if (!id.startsWith("fake-stream-")) throw new Error("id de stream inesperado: " + id);
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    osc.frequency.value = 440;
    const gain = ctx.createGain();
    gain.gain.value = 0.1;
    const dest = ctx.createMediaStreamDestination();
    osc.connect(gain).connect(dest);
    osc.start();
    return dest.stream;
  };
})();

// Ladrido de perrito (grabación real, frontend/public/sonidos/ladrido.mp3) al verificarse un pago.
// El navegador solo deja sonar después de que el usuario haya tocado la página alguna vez (en Caja
// siempre pasa); si no se puede, no suena y no pasa nada.

const RUTA = "/sonidos/ladrido.mp3";

let audio: HTMLAudioElement | null = null;

function obtenerAudio(): HTMLAudioElement | null {
  try {
    if (!audio) {
      audio = new Audio(RUTA);
      audio.preload = "auto";
    }
    return audio;
  } catch {
    return null;
  }
}

/** Suena el ladrido (si ya estaba sonando, vuelve a empezar). */
export function ladrar() {
  const a = obtenerAudio();
  if (!a) return;
  try {
    a.muted = false;
    a.currentTime = 0;
    void a.play().catch(() => undefined);
  } catch {
    // Sin audio: no pasa nada.
  }
}

// Con el primer toque en la página se "desbloquea" el audio (reproduce en silencio y pausa), así el
// ladrido puede sonar después sin que nadie toque nada.
if (typeof window !== "undefined") {
  const desbloquear = () => {
    window.removeEventListener("pointerdown", desbloquear);
    window.removeEventListener("keydown", desbloquear);
    const a = obtenerAudio();
    if (!a) return;
    a.muted = true;
    void a
      .play()
      .then(() => {
        a.pause();
        a.currentTime = 0;
      })
      .catch(() => undefined)
      .finally(() => {
        a.muted = false;
      });
  };
  window.addEventListener("pointerdown", desbloquear);
  window.addEventListener("keydown", desbloquear);
}

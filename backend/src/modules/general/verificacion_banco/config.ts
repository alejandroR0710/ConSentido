// Verificación de transferencias Bancolombia. Sin BANCOLOMBIA_SYNC_KEY la ruta de entrada rechaza todo;
// sin BANCOLOMBIA_VERIFICAR_DESDE (ISO, hora Colombia) la función queda apagada.
let avisadoInvalido: string | null = null; // avisa una vez por valor, no en cada petición

export function configBancolombia(): {
  clave: string | null;
  scriptUrl: string | null;
  scriptToken: string | null;
  desde: Date | null;
} {
  const v = (n: string) => process.env[n]?.trim() || null;
  const crudo = v("BANCOLOMBIA_VERIFICAR_DESDE");
  let desde: Date | null = null;
  if (crudo) {
    // Sin zona explícita se interpreta como hora de Colombia (-05:00).
    const iso = /(Z|[+-]\d{2}:?\d{2})$/.test(crudo) ? crudo : `${crudo}-05:00`;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) {
      if (avisadoInvalido !== crudo) {
        console.warn(`[verificacion_banco] BANCOLOMBIA_VERIFICAR_DESDE inválido ("${crudo}"): la verificación queda apagada`);
        avisadoInvalido = crudo;
      }
    } else {
      desde = d;
    }
  }
  return {
    clave: v("BANCOLOMBIA_SYNC_KEY"),
    scriptUrl: v("BANCOLOMBIA_SCRIPT_URL"),
    scriptToken: v("BANCOLOMBIA_SCRIPT_TOKEN"),
    desde,
  };
}

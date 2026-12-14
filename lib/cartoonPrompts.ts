/** Comic-strip framing shared by cartoon generation and art revision — distinct
 *  from the editorial-illustration prompt builder, since this wants drawn
 *  characters and a gag, not abstract conceptual art. */
export function buildCartoonImagenPrompt(scene: string): string {
  return [
    `Single-panel gag cartoon illustration for "Today in Neopolis," a daily comic strip about life in a fast-growing Indian tech-hub suburb near Hyderabad.`,
    `Scene: ${scene}`,
    "Style: colorful hand-drawn editorial cartoon, bold clean outlines, expressive exaggerated characters, warm satirical newspaper-comic tone.",
    "Mood: upbeat and amused, not grim — characters should look delighted, wry-smiling, or comically exasperated at worst; avoid haggard, hollow-eyed, slumped, defeated, or exhausted expressions and posture even if the scene describes a frustrating moment.",
    "Strictly no text, no words, no letters, no numbers, no speech bubbles, no signage, no logos.",
    "Characters must be generic illustrated figures — not real, recognizable, or identifiable people, celebrities, or public figures.",
  ].join(" ");
}

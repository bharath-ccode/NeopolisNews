import { NextRequest, NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { createAdminClient } from "@/lib/supabase/server";
import { uploadBufferToNewsMedia } from "@/lib/serverStorage";
import { generateAiImage } from "@/lib/generateAiImage";
import { watermarkCartoon } from "@/lib/watermarkCartoon";
import { buildCartoonImagenPrompt } from "@/lib/cartoonPrompts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const client = new Anthropic();

function buildRevisionTextPrompt(opts: { title: string; caption: string | null; feedback: string }): string {
  const { title, caption, feedback } = opts;
  return `You write "Today in Neopolis," a daily single-panel gag cartoon about life in Kokapet/Narsingi, a fast-growing IT-corridor suburb of Hyderabad under heavy construction — new towers, traffic, real-estate launches, tech professionals commuting.

This cartoon's title is "${title}"${caption ? ` and its caption (the punchline under the panel) is "${caption}"` : ""}. The title and caption are staying exactly as they are — only the drawing itself is being revised.

An editor looked at the existing artwork and left this feedback on what to change about the drawing:
"${feedback}"

Write ONE vivid sentence describing exactly what should now be drawn in the panel — characters, setting, action — for an illustrator, incorporating the editor's feedback while still matching the title and caption above. No dialogue or on-panel text.

Respond with valid JSON ONLY (no markdown fences) with this exact structure:
{ "scene": "..." }`;
}

/** POST { feedback } — revises an already-saved cartoon's ARTWORK ONLY (title
 *  and caption are untouched here; those are plain field edits in the main
 *  PATCH route). There's no stored scene to tweak — cartoon generation never
 *  persists one — so this asks Claude to write a fresh scene grounded in the
 *  cartoon's current title/caption plus the editor's feedback, then
 *  illustrates that with Gemini exactly like initial generation does.
 *  Returns a new clean, watermarked artwork_url for the admin to preview;
 *  nothing is saved to the cartoon until the edit panel's own Save, same
 *  review-before-commit pattern as every other AI generation path here. */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const body = (await req.json().catch(() => ({}))) as { feedback?: string };
  const feedback = body.feedback?.trim();
  if (!feedback) return NextResponse.json({ error: "Feedback comment is required." }, { status: 400 });

  const admin = createAdminClient();
  const { data: cartoon } = await admin
    .from("daily_cartoons")
    .select("title, caption")
    .eq("id", params.id)
    .single();
  if (!cartoon) return NextResponse.json({ error: "Cartoon not found" }, { status: 404 });

  let scene: string;
  try {
    const message = await client.messages.create({
      model: "claude-sonnet-4-6",
      max_tokens: 256,
      messages: [{
        role: "user",
        content: buildRevisionTextPrompt({ title: cartoon.title, caption: cartoon.caption, feedback }),
      }],
    });
    const text = (message.content[0] as { type: string; text: string }).text.trim();
    const cleaned = text.replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/```\s*$/i, "");
    scene = (JSON.parse(cleaned) as { scene: string }).scene;
  } catch (err) {
    console.error("cartoon art revision: writing step failed:", err);
    return NextResponse.json({ error: "Failed to write the revised scene." }, { status: 502 });
  }

  try {
    const { buffer, mimeType } = await generateAiImage(buildCartoonImagenPrompt(scene), "4:3");
    const watermarked = await watermarkCartoon(buffer, mimeType);
    const artwork_url = await uploadBufferToNewsMedia(watermarked, "png", "image/png", "cartoons");
    return NextResponse.json({ artwork_url });
  } catch (err) {
    console.error("cartoon art revision: image step failed:", err);
    const message = err instanceof Error ? err.message : "Image generation failed";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

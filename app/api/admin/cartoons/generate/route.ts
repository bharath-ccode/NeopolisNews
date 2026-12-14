import { NextRequest, NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { fetchHeadlines, fetchArticleSource, type ArticleSource } from "@/lib/digestSources";
import { uploadBufferToNewsMedia } from "@/lib/serverStorage";
import { generateAiImage } from "@/lib/generateAiImage";
import { watermarkCartoon } from "@/lib/watermarkCartoon";
import { buildCartoonImagenPrompt } from "@/lib/cartoonPrompts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const client = new Anthropic();

interface GeneratedCartoon {
  title: string;
  caption: string;
  scene: string;
}

function buildTextPrompt(opts: { headlineText?: string; source?: ArticleSource; notes?: string }): string {
  const { headlineText, source, notes } = opts;

  const material = source
    ? `The editor pasted this specific article to base the cartoon on:\nTitle: ${source.pageTitle}\nContent: ${source.text}`
    : `Today's headlines, each tagged with its scope:\n${headlineText}`;

  return `You write "Today in Neopolis," a daily single-panel gag cartoon read by Hyderabad tech professionals living in Kokapet/Narsingi, a fast-growing IT-corridor suburb under heavy construction. The recurring cast and setting are Neopolis-flavored, but the SUBJECT of the joke should mostly be broader current affairs — national and global news, technology advancements (AI, gadgets, startups, the internet), politics, sports, pop culture — given a witty spin. It should NOT default to a hyperlocal complaint about Neopolis traffic/construction/pollution/builders every single day; keep that angle for roughly one day in four or five, when a [Hyderabad] headline is genuinely the funniest option.

TONE — this is the part that matters most: the cartoon must read as warm, upbeat, and genuinely funny, never grim, cynical, or depressing. A newsroom's top headlines skew toward war, disaster, tragedy, and scandal, but those make poor gag cartoons — SKIP any headline that's about death, violence, disaster, serious crime, grief, or active human suffering, no matter how prominent it is. Instead pick (or pivot to) whichever available headline has real comic/absurd/quirky potential — a funny side-effect, an ironic twist, an everyday-life angle, a lighthearted take on a tech or culture trend — and treat even a serious-sounding story (an economic policy, an AI breakthrough, a political spat) from its most amusing, optimistic angle rather than its darkest one. The humor should feel like something to smile at over morning coffee, not a wry comment on how bad things are.

AVOID specifically: cynical "gotcha" framing that accuses a company/institution of secretly exploiting people ("they're always watching you," "you're not really in control," "this is what they don't tell you") — that reads as a bitter op-ed, not a gag. Also avoid depicting the human character(s) as tired, defeated, hollow-eyed, slumped, or resigned, even when the joke is about an annoyance (an outage, a bug, a delay) — they should look amused, baffled, or comically indignant instead, like someone enjoying telling this story at dinner, not someone worn down by it. The caption should land as a clever punchline, not a complaint or a warning.

${material}
${notes ? `\nEditor's notes: ${notes}` : ""}

${source
  ? "Write a warm, witty, optimistic gag cartoon based on that article, finding its lightest and funniest angle"
  : "Pick ONE headline with real gag potential — lean toward a [World] or [India] story about current affairs or technology unless a [Hyderabad] one is clearly funnier today, and actively skip grim/tragic headlines even if they're the top story — and write a warm, witty, optimistic gag cartoon about it, optionally told through the eyes of a Neopolis resident reacting to it when that angle adds something (it doesn't have to mention Neopolis at all)"} — gentle observational humor that a Hyderabad tech professional would smile at over their morning coffee, not a cynical or mean-spirited jab.

Format your response as valid JSON ONLY (no markdown fences) with this exact structure:
{
  "title": "Short cartoon title under 60 characters, e.g. The Site Visit",
  "caption": "One witty punchline under 150 characters, the line under the panel",
  "scene": "One vivid sentence describing exactly what's drawn in the panel — characters, setting, action — for an illustrator. No dialogue or on-panel text."
}`;
}

/** POST { url?, notes? } — either base the cartoon on a specific article the
 *  admin pasted a link to, or pick from today's local headlines; either way
 *  "notes" steers the take. Writes a title/caption/scene with Claude,
 *  illustrates it with Gemini, and returns a ready-to-review draft for the
 *  admin form. Nothing is saved until the admin hits Publish/Save draft. */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { url?: string; notes?: string };
  const url = body.url?.trim() || undefined;
  const notes = body.notes?.trim() || undefined;

  let source: ArticleSource | undefined;
  let headlineText: string | undefined;

  if (url) {
    try {
      source = await fetchArticleSource(url);
    } catch (err) {
      console.error("cartoon generate: article fetch failed:", err);
      const detail = err instanceof Error ? err.message : "";
      return NextResponse.json(
        { error: `Couldn't fetch that link${detail ? ` (${detail})` : ""} — check the URL and try again.` },
        { status: 400 }
      );
    }
  } else {
    // Pulls from world + India + Hyderabad feeds (not just the city-local
    // ones) so the model has real current-affairs/tech material to riff on
    // instead of only ever landing on a Neopolis-area civic complaint.
    const [intl, national, city] = await Promise.all([
      fetchHeadlines("international"),
      fetchHeadlines("national"),
      fetchHeadlines("city"),
    ]);
    const tagged = [
      ...intl.map((h) => ({ ...h, scope: "World" })),
      ...national.map((h) => ({ ...h, scope: "India" })),
      ...city.map((h) => ({ ...h, scope: "Hyderabad" })),
    ];
    if (tagged.length === 0) {
      return NextResponse.json(
        { error: "No headlines available right now — try again shortly." },
        { status: 502 }
      );
    }
    headlineText = tagged
      .map((h, i) => `${i + 1}. [${h.scope} · ${h.source}] ${h.title}${h.description ? ` — ${h.description}` : ""}`)
      .join("\n");
  }

  let generated: GeneratedCartoon;
  try {
    const message = await client.messages.create({
      model: "claude-sonnet-4-6",
      max_tokens: 512,
      messages: [{ role: "user", content: buildTextPrompt({ headlineText, source, notes }) }],
    });
    const text = (message.content[0] as { type: string; text: string }).text.trim();
    const cleaned = text.replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/```\s*$/i, "");
    generated = JSON.parse(cleaned) as GeneratedCartoon;
  } catch (err) {
    console.error("cartoon generate: writing step failed:", err);
    return NextResponse.json({ error: "Failed to write the cartoon." }, { status: 502 });
  }

  try {
    const { buffer, mimeType } = await generateAiImage(buildCartoonImagenPrompt(generated.scene), "4:3");
    const watermarked = await watermarkCartoon(buffer, mimeType);
    const image_url = await uploadBufferToNewsMedia(watermarked, "png", "image/png", "cartoons");

    return NextResponse.json({
      title: generated.title,
      caption: generated.caption,
      image_url,
    });
  } catch (err) {
    console.error("cartoon generate: image step failed:", err);
    // Admin-only route — safe to surface the real reason (usually a Gemini
    // safety/policy refusal) instead of a generic message, so the admin knows
    // whether to just retry or adjust the notes/take before regenerating.
    const message = err instanceof Error ? err.message : "Image generation failed";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

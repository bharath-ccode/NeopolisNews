import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { awardPoints, CAPTION_CONTEST_POINTS } from "@/lib/points";
import { bakePublishedCartoonImage } from "@/lib/bakeCartoonText";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** GET — caption entries for winner picking. */
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("cartoon_captions")
    .select("id, user_id, author_name, body, created_at")
    .eq("cartoon_id", params.id)
    .order("created_at", { ascending: true });

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data ?? []);
}

/** PATCH { status? } to publish/unpublish, { winner_caption_id } to close a
 *  contest, or any of { title, caption, artist_name, publish_date, is_contest,
 *  artwork_url } to edit an already-saved cartoon's fields/art. A field edit
 *  re-bakes image_url from the (possibly new) artwork_url + title/caption
 *  when the cartoon is currently published, same as the publish transition
 *  below — otherwise a title/caption tweak wouldn't match the text already
 *  baked into the live image. */
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const body = await req.json().catch(() => null);
  const { status, winner_caption_id, title, caption, artist_name, publish_date, is_contest, artwork_url } = body ?? {};

  const admin = createAdminClient();

  const { data: cartoon } = await admin
    .from("daily_cartoons")
    .select("id, title, caption, is_contest, winner_user_id, status, artwork_url, image_url")
    .eq("id", params.id)
    .single();
  if (!cartoon) return NextResponse.json({ error: "Cartoon not found" }, { status: 404 });

  if (winner_caption_id) {
    if (!cartoon.is_contest)
      return NextResponse.json({ error: "Not a contest cartoon." }, { status: 400 });

    const { data: entry } = await admin
      .from("cartoon_captions")
      .select("id, user_id, author_name, body")
      .eq("id", winner_caption_id)
      .eq("cartoon_id", params.id)
      .single();
    if (!entry) return NextResponse.json({ error: "Caption entry not found." }, { status: 404 });

    const { error } = await admin
      .from("daily_cartoons")
      .update({
        winner_user_id: entry.user_id,
        winner_name:    entry.author_name,
        winner_caption: entry.body,
        caption:        entry.body, // the winning caption becomes the cartoon's caption
      })
      .eq("id", params.id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    await awardPoints(admin, {
      userId:      entry.user_id,
      points:      CAPTION_CONTEST_POINTS,
      sourceType:  "caption_contest_win",
      sourceId:    cartoon.id,
      description: `Won the caption contest: ${cartoon.title}`,
    });

    return NextResponse.json({ ok: true, winner: entry.author_name });
  }

  if (status === "published" || status === "draft") {
    const patch: Record<string, unknown> = { status };
    const artworkUrl = cartoon.artwork_url || cartoon.image_url;

    if (status === "published" && cartoon.status !== "published") {
      // Fresh transition into published — bake from the clean artwork so
      // re-publishing never stacks text on top of a previous bake.
      try {
        patch.image_url = await bakePublishedCartoonImage(artworkUrl, cartoon.title, cartoon.caption);
      } catch (err) {
        console.error("cartoon publish (patch): baking failed:", err);
      }
    } else if (status === "draft" && cartoon.artwork_url) {
      patch.image_url = cartoon.artwork_url; // revert to the clean, unbaked art
    }

    const { error } = await admin
      .from("daily_cartoons")
      .update(patch)
      .eq("id", params.id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true, status });
  }

  const hasFieldEdit = [title, caption, artist_name, publish_date, is_contest, artwork_url]
    .some((v) => v !== undefined);
  if (hasFieldEdit) {
    const patch: Record<string, unknown> = {};
    if (title !== undefined)        patch.title = String(title).trim();
    if (caption !== undefined)      patch.caption = String(caption).trim() || null;
    if (artist_name !== undefined)  patch.artist_name = String(artist_name).trim() || "NeopolisNews";
    if (publish_date !== undefined) patch.publish_date = publish_date;
    if (is_contest !== undefined)   patch.is_contest = Boolean(is_contest);
    if (artwork_url !== undefined)  patch.artwork_url = String(artwork_url).trim();

    if (title !== undefined && !patch.title) {
      return NextResponse.json({ error: "Title cannot be empty." }, { status: 400 });
    }

    if (cartoon.status === "published") {
      const finalArtwork = (patch.artwork_url as string) ?? cartoon.artwork_url ?? cartoon.image_url;
      const finalTitle   = (patch.title as string)   ?? cartoon.title;
      const finalCaption = "caption" in patch ? (patch.caption as string | null) : cartoon.caption;
      try {
        patch.image_url = await bakePublishedCartoonImage(finalArtwork, finalTitle, finalCaption);
      } catch (err) {
        console.error("cartoon edit: re-bake failed:", err);
      }
    } else if (artwork_url !== undefined) {
      patch.image_url = patch.artwork_url; // draft: image_url mirrors the clean artwork
    }

    const { error } = await admin
      .from("daily_cartoons")
      .update(patch)
      .eq("id", params.id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const admin = createAdminClient();
  const { error } = await admin.from("daily_cartoons").delete().eq("id", params.id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}

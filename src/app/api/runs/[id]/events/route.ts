import {
  AuthError,
  WorkspaceAccessError,
  getAuthenticatedContext,
} from "@/lib/supabase/workspace-context";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await getAuthenticatedContext();
    if (!ctx.activeWorkspace) {
      return new Response("No active workspace", { status: 400 });
    }

    const { id: runId } = await params;
    const workspaceId = ctx.activeWorkspace.id;

    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        let lastSeq = 0;
        let closed = false;

        const send = (event: string, data: unknown) => {
          if (closed) return;
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
          );
        };

        try {
          for (let tick = 0; tick < 240; tick++) {
            const { data: events } = await ctx.supabase
              .from("run_events")
              .select("seq, event_type, message, payload_json, created_at")
              .eq("run_id", runId)
              .eq("workspace_id", workspaceId)
              .gt("seq", lastSeq)
              .order("seq", { ascending: true });

            if (events && events.length > 0) {
              for (const ev of events) {
                lastSeq = ev.seq;
                send("progress", ev);
              }
            }

            const { data: run } = await ctx.supabase
              .from("runs")
              .select("status, error_message")
              .eq("id", runId)
              .eq("workspace_id", workspaceId)
              .maybeSingle();

            if (
              !run ||
              ["completed", "failed", "cancelled", "incomplete"].includes(
                run.status
              )
            ) {
              send("status", {
                status: run?.status ?? "not_found",
                error: run?.error_message ?? null,
              });
              break;
            }

            await new Promise((r) => setTimeout(r, 500));
          }
        } finally {
          closed = true;
          controller.close();
        }
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  } catch (err) {
    if (err instanceof AuthError || err instanceof WorkspaceAccessError) {
      return new Response(err.message, { status: err.status });
    }
    return new Response("Internal server error", { status: 500 });
  }
}

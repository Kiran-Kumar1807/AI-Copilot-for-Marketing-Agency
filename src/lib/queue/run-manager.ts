import type { SupabaseClient } from "@supabase/supabase-js";

export type RunEventType =
  | "status"
  | "tool_start"
  | "tool_progress"
  | "tool_result"
  | "warning"
  | "error"
  | "done";

export class RunEventEmitter {
  private seq = 0;

  constructor(
    private readonly supabase: SupabaseClient,
    private readonly agencyId: string,
    private readonly workspaceId: string,
    private readonly runId: string,
    initialSeq = 0
  ) {
    this.seq = initialSeq;
  }

  async emit(
    eventType: RunEventType,
    message: string,
    payload: Record<string, unknown> = {}
  ): Promise<void> {
    this.seq += 1;
    await this.supabase.from("run_events").insert({
      agency_id: this.agencyId,
      workspace_id: this.workspaceId,
      run_id: this.runId,
      seq: this.seq,
      event_type: eventType,
      message,
      payload_json: payload,
    });
  }

  async isCancelled(): Promise<boolean> {
    const { data } = await this.supabase
      .from("runs")
      .select("status")
      .eq("id", this.runId)
      .eq("workspace_id", this.workspaceId)
      .maybeSingle();

    return data?.status === "cancelled";
  }

  async saveCheckpoint(checkpoint: Record<string, unknown>): Promise<void> {
    await this.supabase
      .from("runs")
      .update({ checkpoint_json: checkpoint })
      .eq("id", this.runId)
      .eq("workspace_id", this.workspaceId);
  }
}

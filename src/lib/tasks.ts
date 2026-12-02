import { randomInt } from "node:crypto";
import { BASE, type Chapter, type CourseContext, WelearnClient } from "./welearn";

export type LogLevel = "info" | "ok" | "warn" | "error" | "muted";
export type TaskStatus = "running" | "done" | "cancelled" | "error";

export type Stats = {
  total: number;
  done: number;
  ok: number;
  fail: number;
  skipped: number;
  way1Ok: number;
  way1Fail: number;
  way2Ok: number;
  way2Fail: number;
};

export type TaskEvent =
  | { kind: "log"; level: LogLevel; message: string; ts: number }
  | { kind: "stats"; stats: Stats }
  | { kind: "status"; status: TaskStatus; message?: string }
  | {
      kind: "chapter";
      action: "start" | "ok" | "fail" | "skip" | "tick";
      location: string;
      elapsed?: number;
      planned?: number;
      note?: string;
    }
  | { kind: "progress"; done: number; total: number };

export type TaskOptions = {
  mode: "accuracy" | "time";
  cid: string;
  /** -1 表示全部单元 */
  unit: number;
  /** 正确率：单个数字，或 [min, max] */
  rate?: number | [number, number];
  /** 时长：单个秒数，或 [min, max] */
  seconds?: number | [number, number];
  concurrency: number;
  requestInterval: number;
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

let taskSeq = 0;

export class Task {
  readonly id = `t${Date.now().toString(36)}${(taskSeq++).toString(36)}`;
  readonly createdAt = Date.now();
  status: TaskStatus = "running";
  readonly stats: Stats = {
    total: 0,
    done: 0,
    ok: 0,
    fail: 0,
    skipped: 0,
    way1Ok: 0,
    way1Fail: 0,
    way2Ok: 0,
    way2Fail: 0,
  };

  private events: TaskEvent[] = [];
  private listeners = new Set<(event: TaskEvent) => void>();
  private controller = new AbortController();
  private cancelled = false;

  constructor(
    private readonly client: WelearnClient,
    readonly options: TaskOptions,
  ) {}

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  cancel(): void {
    if (this.status !== "running") return;
    this.cancelled = true;
    this.controller.abort();
  }

  subscribe(listener: (event: TaskEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  backlog(): TaskEvent[] {
    return this.events.slice();
  }

  snapshot() {
    return { id: this.id, status: this.status, stats: { ...this.stats }, options: this.options };
  }

  private emit(event: TaskEvent): void {
    this.events.push(event);
    if (this.events.length > 4000) this.events.splice(0, 1000);
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        /* 单个订阅者出错不影响任务 */
      }
    }
  }

  private log(level: LogLevel, message: string): void {
    this.emit({ kind: "log", level, message, ts: Date.now() });
  }

  private bump(partial: Partial<Stats>): void {
    Object.assign(this.stats, partial);
    this.emit({ kind: "stats", stats: { ...this.stats } });
  }

  private finish(status: TaskStatus, message?: string): void {
    this.status = status;
    this.emit({ kind: "status", status, message });
    if (status !== "running") this.listeners.clear();
  }

  async run(): Promise<void> {
    try {
      this.log("info", `任务开始：${this.options.mode === "accuracy" ? "刷完成度/正确率" : "刷学习时长"}`);
      const context = await this.client.getCourseContext(this.options.cid);

      const unitIndexes =
        this.options.unit < 0 ? context.units.map((unit) => unit.index) : [this.options.unit];

      const chapters: Chapter[] = [];
      for (const unitIndex of unitIndexes) {
        const unit = context.units[unitIndex];
        if (!unit) continue;
        this.log("muted", `读取单元：${unit.unitname} ${unit.name}`);
        const list = await this.client.getChapters(
          context.cid,
          context.uid,
          context.classid,
          unitIndex,
        );
        chapters.push(...list);
      }

      if (chapters.length === 0) {
        this.log("warn", "没有找到任何章节，任务结束");
        this.finish("done", "没有可处理的章节");
        return;
      }

      this.bump({ total: chapters.length });
      this.emit({ kind: "progress", done: 0, total: chapters.length });

      if (this.options.mode === "accuracy") {
        await this.runAccuracy(context, chapters);
      } else {
        await this.runTime(context, chapters);
      }

      if (this.cancelled) {
        this.finish("cancelled", "任务已取消");
        return;
      }

      const { ok, fail, skipped, way1Ok, way1Fail, way2Ok, way2Fail } = this.stats;
      if (this.options.mode === "accuracy") {
        this.log(
          fail > 0 ? "warn" : "ok",
          `全部结束：成功 ${ok}，失败 ${fail}，跳过 ${skipped}（方式1 ${way1Ok}/${way1Fail}，方式2 ${way2Ok}/${way2Fail}）`,
        );
      } else {
        this.log(
          fail > 0 ? "warn" : "ok",
          `全部结束：成功 ${ok}，失败 ${fail}，跳过 ${skipped}`,
        );
      }
      this.finish("done");
    } catch (error) {
      if (this.cancelled) {
        this.finish("cancelled", "任务已取消");
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      this.log("error", `任务失败：${message}`);
      this.finish("error", message);
    }
  }

  // ---------------- 刷完成度 / 正确率 ----------------

  private buildAccuracyPayload(rate: string): string {
    return (
      '{"cmi":{"completion_status":"completed","interactions":[],"launch_data":"",' +
      '"progress_measure":"1","score":{"scaled":"' +
      rate +
      '","raw":"100"},"session_time":"0","success_status":"unknown",' +
      '"total_time":"0","mode":"normal"},"adl":{"data":[]},"cci":{"data":[],' +
      '"service":{"dictionary":{"headword":"","short_cuts":""},"new_words":[],"notes":[],' +
      '"writing_marking":[],"record":{"files":[]},"play":{"offline_media_id":"9999"}},' +
      '"retry_count":"0","submit_time":""}}[INTERACTIONINFO]'
    );
  }

  private nextRate(): string {
    const rate = this.options.rate ?? [90, 95];
    if (Array.isArray(rate)) return String(randomInt(rate[0], rate[1] + 1));
    return String(rate);
  }

  private async runAccuracy(context: CourseContext, chapters: Chapter[]): Promise<void> {
    for (const chapter of chapters) {
      if (this.cancelled) return;

      if (chapter.isvisible === "false") {
        this.log("muted", `跳过未开放：${chapter.location}`);
        this.bump({ done: this.stats.done + 1, skipped: this.stats.skipped + 1 });
        this.emit({ kind: "chapter", action: "skip", location: chapter.location, note: "未开放" });
        continue;
      }

      if (!chapter.iscomplete.includes("未")) {
        this.log("muted", `已完成：${chapter.location}`);
        this.bump({ done: this.stats.done + 1, skipped: this.stats.skipped + 1 });
        this.emit({ kind: "chapter", action: "skip", location: chapter.location, note: "已完成" });
        continue;
      }

      const rate = this.nextRate();
      this.emit({ kind: "chapter", action: "start", location: chapter.location, note: `正确率 ${rate}%` });

      try {
        const referer = this.client.refererStudy(context.cid, context.classid, chapter.id);
        const common = { cid: context.cid, scoid: chapter.id, uid: context.uid };

        await this.client.postAjax(
          { action: "startsco160928", ...common },
          referer,
          this.signal,
        );

        const infoResponse = await this.client.postAjax(
          { action: "setscoinfo", ...common, data: this.buildAccuracyPayload(rate), isend: "False" },
          referer,
          this.signal,
        );
        const way1 = infoResponse.includes('"ret":0');

        const saveResponse = await this.client.postAjax(
          {
            action: "savescoinfo160928",
            ...common,
            progress: "100",
            crate: rate,
            status: "unknown",
            cstatus: "completed",
            trycount: "0",
          },
          referer,
          this.signal,
        );
        const way2 = saveResponse.includes('"ret":0');

        this.bump({
          done: this.stats.done + 1,
          ok: this.stats.ok + 1,
          way1Ok: this.stats.way1Ok + (way1 ? 1 : 0),
          way1Fail: this.stats.way1Fail + (way1 ? 0 : 1),
          way2Ok: this.stats.way2Ok + (way2 ? 1 : 0),
          way2Fail: this.stats.way2Fail + (way2 ? 0 : 1),
        });

        this.log(
          way1 && way2 ? "ok" : "warn",
          `${chapter.location} → 正确率 ${rate}%｜方式1：${way1 ? "成功" : "失败"}｜方式2：${way2 ? "成功" : "失败"}`,
        );
        this.emit({
          kind: "chapter",
          action: way1 && way2 ? "ok" : "fail",
          location: chapter.location,
          note: `正确率 ${rate}%`,
        });
      } catch (error) {
        if (this.cancelled) return;
        this.bump({
          done: this.stats.done + 1,
          fail: this.stats.fail + 1,
          way1Fail: this.stats.way1Fail + 1,
          way2Fail: this.stats.way2Fail + 1,
        });
        const message = error instanceof Error ? error.message : String(error);
        this.log("error", `${chapter.location} → 失败：${message}`);
        this.emit({ kind: "chapter", action: "fail", location: chapter.location, note: message });
      }

      this.emit({ kind: "progress", done: this.stats.done, total: this.stats.total });
      await sleep(this.options.requestInterval * 250);
    }
  }

  // ---------------- 刷学习时长 ----------------

  private nextLearningTime(): number {
    const seconds = this.options.seconds ?? 0;
    if (Array.isArray(seconds)) return randomInt(seconds[0], seconds[1] + 1);
    return seconds;
  }

  private async runTime(context: CourseContext, chapters: Chapter[]): Promise<void> {
    const queue = [...chapters];
    const concurrency = Math.max(1, Math.min(this.options.concurrency, 10));

    const worker = async () => {
      while (!this.cancelled && queue.length > 0) {
        const chapter = queue.shift();
        if (!chapter) break;
        await this.simulate(context, chapter);
        this.emit({ kind: "progress", done: this.stats.done, total: this.stats.total });
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => worker()));
  }

  private async simulate(context: CourseContext, chapter: Chapter): Promise<void> {
    const learningTime = this.nextLearningTime();
    const common = { uid: context.uid, cid: context.cid, scoid: chapter.id };
    const referer = `${BASE}/student/StudyCourse.aspx`;
    const interval = this.options.requestInterval;

    this.emit({
      kind: "chapter",
      action: "start",
      location: chapter.location,
      planned: learningTime,
    });

    try {
      await sleep(interval * 1000);
      if (this.cancelled) return;

      let response = await this.client.postAjax(
        { ...common, action: "getscoinfo_v7" },
        referer,
        this.signal,
      );

      if (response.includes("学习数据不正确")) {
        await sleep(interval * 1000);
        await this.client.postAjax({ ...common, action: "startsco160928" }, referer, this.signal);
        response = await this.client.postAjax(
          { ...common, action: "getscoinfo_v7" },
          referer,
          this.signal,
        );
        if (response.includes("学习数据不正确")) {
          throw new Error("学习数据不正确，服务端拒绝该章节");
        }
      }

      let crate = "";
      let cstatus = "not_attempted";
      let progress = "0";
      let totalTime = "0";
      let sessionTime = "0";

      try {
        const comment = (JSON.parse(response) as { comment?: string }).comment;
        if (comment && comment.includes("cmi")) {
          const cmi = (JSON.parse(comment) as { cmi: Record<string, any> }).cmi;
          crate = cmi.score?.scaled ?? "";
          cstatus = cmi.completion_status ?? "not_attempted";
          progress = cmi.progress_measure ?? "0";
          totalTime = cmi.total_time ?? "0";
          sessionTime = cmi.session_time ?? "0";
        }
      } catch {
        /* 结构异常时按全新章节处理，与脚本行为一致 */
      }

      await sleep(interval * 1000);
      if (this.cancelled) return;

      await this.client.postAjax(
        {
          ...common,
          action: "keepsco_with_getticket_with_updatecmitime",
          session_time: sessionTime,
          total_time: totalTime,
        },
        referer,
        this.signal,
      );

      for (let current = 1; current <= learningTime; current += 1) {
        await sleep(1000);
        if (this.cancelled) return;

        if (current % 60 === 0) {
          await this.client.postAjax(
            {
              ...common,
              action: "keepsco_with_getticket_with_updatecmitime",
              session_time: sessionTime,
              total_time: totalTime,
            },
            referer,
            this.signal,
          );
        }

        if (current % 5 === 0 || current === learningTime) {
          this.emit({
            kind: "chapter",
            action: "tick",
            location: chapter.location,
            elapsed: current,
            planned: learningTime,
          });
        }
      }

      await sleep(interval * 1000);
      if (this.cancelled) return;

      await this.client.postAjax(
        {
          ...common,
          action: "savescoinfo160928",
          crate,
          cstatus,
          status: "unknown",
          progress,
          trycount: "0",
        },
        referer,
        this.signal,
      );

      this.bump({ done: this.stats.done + 1, ok: this.stats.ok + 1 });
      this.log("ok", `${chapter.location} → 已增加 ${learningTime} 秒`);
      this.emit({
        kind: "chapter",
        action: "ok",
        location: chapter.location,
        elapsed: learningTime,
        planned: learningTime,
      });
    } catch (error) {
      if (this.cancelled) return;
      const message = error instanceof Error ? error.message : String(error);
      this.bump({ done: this.stats.done + 1, fail: this.stats.fail + 1 });
      this.log("error", `${chapter.location} → 失败：${message}`);
      this.emit({ kind: "chapter", action: "fail", location: chapter.location, note: message });
    }
  }
}

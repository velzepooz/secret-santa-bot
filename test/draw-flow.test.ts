import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/d1";
import { getPlatformProxy } from "wrangler";
import { performDraw } from "../src/bot/commands/draw.ts";
import type { BotContext } from "../src/bot/context.ts";
import { GroupRepository, ParticipantRepository, WishlistRepository } from "../src/db/repositories/index.ts";
import { groups, participants, wishlistItems } from "../src/db/schema.ts";
import { DrawService, GroupService } from "../src/services/index.ts";

const MIGRATIONS = join(import.meta.dirname, "../migrations");

let platform: Awaited<ReturnType<typeof getPlatformProxy<{ DB: D1Database }>>>;

beforeAll(async () => {
  platform = await getPlatformProxy<{ DB: D1Database }>({ persist: false });
  for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    for (const statement of readFileSync(join(MIGRATIONS, file), "utf8").split("--> statement-breakpoint")) {
      await platform.env.DB.prepare(statement).run();
    }
  }
}, 30_000);

afterAll(() => platform?.dispose());

// Counts queries the way D1 does: a batch is one query.
function countQueries(d1: D1Database) {
  const counter = { queries: 0 };
  const db = new Proxy(d1, {
    get(target, key) {
      if (key === "prepare") {
        return (sql: string) => {
          counter.queries++;
          return target.prepare(sql);
        };
      }
      if (key === "batch") {
        return (statements: D1PreparedStatement[]) => {
          counter.queries -= statements.length - 1;
          return target.batch(statements);
        };
      }
      return Reflect.get(target, key);
    },
  });
  return { db, counter };
}

describe("performDraw", () => {
  it("messages everyone in a large group and escapes their text", async () => {
    const size = 40;
    const { db: d1, counter } = countQueries(platform.env.DB);
    const db = drizzle(d1);

    await db.insert(groups).values({ id: "g", name: "A & <B>", inviteCode: "SANTA-TEST22", organizerTelegramId: "0" });
    for (let i = 0; i < size; i++) {
      await db.insert(participants).values({ id: `p${i}`, groupId: "g", telegramId: `${i}`, displayName: `<${i}>_*` });
      await db.insert(wishlistItems).values({
        id: `w${i}`,
        participantId: `p${i}`,
        item: `USB_C & <${i}>`,
        url: `https://example.com/a_(b)?x="${i}"&y=1`,
      });
    }

    const groupRepo = new GroupRepository(db);
    const participantRepo = new ParticipantRepository(db);
    const replies: string[] = [];
    const sent = new Map<string, string>();
    const ctx = {
      from: { id: 0 },
      reply: async (text: string) => replies.push(text),
      api: { sendMessage: async (chatId: string, text: string) => sent.set(chatId, text) },
      services: {
        groupService: new GroupService(groupRepo, participantRepo),
        drawService: new DrawService(groupRepo, participantRepo, new WishlistRepository(db)),
      },
    } as unknown as BotContext;

    counter.queries = 0;
    await performDraw(ctx, "g");

    // The free plan allows 50 queries per request, and the webhook needs some for itself.
    expect(counter.queries).toBeLessThan(size);
    expect(replies.join()).toContain("A &amp; &lt;B&gt;");
    expect((await groupRepo.findById("g"))?.status).toBe("drawn");

    const saved = await participantRepo.findByGroupId("g");
    expect(new Set(saved.map((p) => p.assignedToId)).size).toBe(size);
    expect(sent.size).toBe(size);
    for (const giver of saved) {
      const receiver = giver.assignedToId!.slice(1);
      expect(receiver).not.toBe(giver.telegramId);
      expect(sent.get(giver.telegramId)).toContain(`<b>&lt;${receiver}&gt;_*</b>`);
      expect(sent.get(giver.telegramId)).toContain(
        `1. USB_C &amp; &lt;${receiver}&gt; <a href="https://example.com/a_(b)?x=&quot;${receiver}&quot;&amp;y=1">`
      );
    }
  });

  // Seeds `excluded` people who must not draw each other plus `others` without restrictions.
  async function drawWithExclusions(id: string, excluded: number, others: number) {
    const db = drizzle(platform.env.DB);
    const groupRepo = new GroupRepository(db);
    const participantRepo = new ParticipantRepository(db);
    await groupRepo.create({ id, name: id, inviteCode: id, organizerTelegramId: "0" });
    for (let i = 0; i < excluded + others; i++) {
      await participantRepo.create({
        id: `${id}-${i}`,
        groupId: id,
        telegramId: `${i}`,
        displayName: `${i}`,
        exclusionGroup: i < excluded ? "x" : null,
      });
    }
    const service = new DrawService(groupRepo, participantRepo, new WishlistRepository(db));
    const result = await service.performDraw(id, "0");
    return { result, group: await groupRepo.findById(id), saved: await participantRepo.findByGroupId(id) };
  }

  it("never pairs people from the same exclusion group", async () => {
    for (let run = 0; run < 10; run++) {
      const { result, saved } = await drawWithExclusions(`ok${run}`, 4, 4);
      expect(result.success).toBe(true);
      expect(new Set(saved.map((p) => p.assignedToId)).size).toBe(8);
      for (const giver of saved.filter((p) => p.exclusionGroup)) {
        expect(saved.find((p) => p.id === giver.assignedToId)!.exclusionGroup).toBeNull();
      }
    }
  });

  it("leaves the group open when exclusions cannot be satisfied", async () => {
    const { result, group, saved } = await drawWithExclusions("impossible", 4, 3);
    expect(result).toEqual({ success: false, error: "no_valid_draw" });
    expect(group?.status).toBe("open");
    expect(saved.every((p) => p.assignedToId === null)).toBe(true);
  });
});

import { eq } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { groups, participants, type Group, type NewGroup, type Participant } from "../schema.ts";

type Database = DrizzleD1Database<Record<string, unknown>>;

export class GroupRepository {
  constructor(private db: Database) {}

  async create(group: NewGroup): Promise<Group> {
    const [created] = await this.db.insert(groups).values(group).returning();
    return created!;
  }

  async findById(id: string): Promise<Group | undefined> {
    const [group] = await this.db.select().from(groups).where(eq(groups.id, id));
    return group;
  }

  async findByInviteCode(inviteCode: string): Promise<Group | undefined> {
    const [group] = await this.db.select().from(groups).where(eq(groups.inviteCode, inviteCode));
    return group;
  }

  /**
   * Saves all assignments and closes the group in one transaction. D1 counts a batch as one
   * query, which keeps large groups under the free plan's 50 queries per request.
   */
  async saveDraw(id: string, assignments: Map<string, Participant>): Promise<void> {
    await this.db.batch([
      this.db.update(groups).set({ status: "drawn", drawnAt: new Date() }).where(eq(groups.id, id)),
      ...Array.from(assignments, ([giverId, receiver]) =>
        this.db
          .update(participants)
          .set({ assignedToId: receiver.id })
          .where(eq(participants.id, giverId))
      ),
    ]);
  }

  async delete(id: string): Promise<void> {
    await this.db.delete(groups).where(eq(groups.id, id));
  }
}

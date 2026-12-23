import type { Participant, Group } from "../db/schema.ts";
import type { GroupRepository } from "../db/repositories/group.repository.ts";
import type { ParticipantRepository } from "../db/repositories/participant.repository.ts";
import type { WishlistRepository } from "../db/repositories/wishlist.repository.ts";

// Even 4 excluded people out of 8 fit about 3% of shuffles, so this many failures means the
// exclusions are almost certainly impossible to satisfy.
const MAX_SHUFFLES = 1000;

export interface DrawResult {
  success: boolean;
  error?: "not_organizer" | "already_drawn" | "too_few_participants" | "group_not_found" | "no_valid_draw";
  assignments?: Map<string, Participant>; // participantId -> assigned participant
}

export interface Assignment {
  giver: Participant;
  receiver: Participant;
  wishlist: { item: string; url: string | null }[];
}

export class DrawService {
  constructor(
    private groupRepo: GroupRepository,
    private participantRepo: ParticipantRepository,
    private wishlistRepo: WishlistRepository
  ) {}

  async performDraw(groupId: string, telegramId: string): Promise<DrawResult> {
    const group = await this.groupRepo.findById(groupId);
    if (!group) {
      return { success: false, error: "group_not_found" };
    }

    if (group.organizerTelegramId !== telegramId) {
      return { success: false, error: "not_organizer" };
    }

    if (group.status === "drawn") {
      return { success: false, error: "already_drawn" };
    }

    const participants = await this.participantRepo.findByGroupId(groupId);
    if (participants.length < 2) {
      return { success: false, error: "too_few_participants" };
    }

    // Perform the draw using cycle algorithm, reshuffling until it respects the exclusions
    let shuffled = this.shuffleArray(participants);
    for (let i = 1; i < MAX_SHUFFLES && hasExcludedPair(shuffled); i++) {
      shuffled = this.shuffleArray(participants);
    }
    if (hasExcludedPair(shuffled)) {
      return { success: false, error: "no_valid_draw" };
    }
    const assignments = new Map<string, Participant>();

    // Create cycle: each person gives to the next, last gives to first
    for (let i = 0; i < shuffled.length; i++) {
      const giver = shuffled[i]!;
      const receiver = shuffled[(i + 1) % shuffled.length]!;
      assignments.set(giver.id, receiver);
    }

    await this.groupRepo.saveDraw(groupId, assignments);

    return { success: true, assignments };
  }

  async getAssignmentDetails(groupId: string, telegramId: string): Promise<Assignment | null> {
    const participant = await this.participantRepo.findByGroupAndTelegramId(groupId, telegramId);
    if (!participant?.assignedToId) {
      return null;
    }

    const receiver = await this.participantRepo.findById(participant.assignedToId);
    if (!receiver) {
      return null;
    }

    const wishlistItems = await this.wishlistRepo.findByParticipantId(receiver.id);

    return {
      giver: participant,
      receiver,
      wishlist: wishlistItems.map((w) => ({ item: w.item, url: w.url })),
    };
  }

  async getAllAssignments(groupId: string): Promise<Assignment[]> {
    const participants = await this.participantRepo.findByGroupId(groupId);
    const wishlistItems = await this.wishlistRepo.findByGroupId(groupId);
    const assignments: Assignment[] = [];

    for (const participant of participants) {
      const receiver = participants.find((p) => p.id === participant.assignedToId);
      if (receiver) {
        assignments.push({
          giver: participant,
          receiver,
          wishlist: wishlistItems
            .filter((w) => w.participantId === receiver.id)
            .map((w) => ({ item: w.item, url: w.url })),
        });
      }
    }

    return assignments;
  }

  private shuffleArray<T>(array: T[]): T[] {
    const result = [...array];
    for (let i = result.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [result[i], result[j]] = [result[j]!, result[i]!];
    }
    return result;
  }
}

function hasExcludedPair(cycle: Participant[]): boolean {
  return cycle.some((giver, i) => {
    const receiver = cycle[(i + 1) % cycle.length]!;
    return giver.exclusionGroup !== null && giver.exclusionGroup === receiver.exclusionGroup;
  });
}

// Pure function for testing - can be used without dependencies
export function createAssignments(participantIds: string[]): Map<string, string> {
  if (participantIds.length < 2) {
    throw new Error("Need at least 2 participants");
  }

  const shuffled = [...participantIds];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
  }

  const assignments = new Map<string, string>();
  for (let i = 0; i < shuffled.length; i++) {
    const giver = shuffled[i]!;
    const receiver = shuffled[(i + 1) % shuffled.length]!;
    assignments.set(giver, receiver);
  }

  return assignments;
}

// Validate that assignments form a valid Secret Santa
export function validateAssignments(assignments: Map<string, string>): boolean {
  const givers = new Set(assignments.keys());
  const receivers = new Set(assignments.values());

  // Everyone must give and receive
  if (givers.size !== receivers.size) return false;

  // Check each person gives to exactly one other person
  for (const [giver, receiver] of assignments) {
    // No self-assignment
    if (giver === receiver) return false;
  }

  // Check everyone receives exactly once
  const receiverCounts = new Map<string, number>();
  for (const receiver of assignments.values()) {
    receiverCounts.set(receiver, (receiverCounts.get(receiver) || 0) + 1);
  }
  for (const count of receiverCounts.values()) {
    if (count !== 1) return false;
  }

  return true;
}

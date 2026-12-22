import { InlineKeyboard } from "grammy";
import type { BotContext } from "../context.ts";
import { escapeHtml } from "../../utils/html.ts";

export async function revealCommand(ctx: BotContext): Promise<void> {
  const telegramId = ctx.from?.id?.toString();
  if (!telegramId) {
    await ctx.reply("Не вдалося вас ідентифікувати. Спробуйте ще раз.");
    return;
  }

  const memberships = await ctx.services.groupService.getUserGroups(telegramId);
  const drawnGroups = memberships.filter((m) => m.group.status === "drawn");

  if (drawnGroups.length === 0) {
    const openGroups = memberships.filter((m) => m.group.status === "open");
    if (openGroups.length > 0) {
      await ctx.reply(
        "У жодній з ваших груп ще не відбулось жеребкування. Зачекайте, поки організатор його проведе!"
      );
    } else {
      await ctx.reply("Ви ще не в жодній групі. Спочатку створіть або приєднайтеся до групи!");
    }
    return;
  }

  // If only one drawn group, show assignment directly
  if (drawnGroups.length === 1) {
    await showAssignment(ctx, drawnGroups[0]!.group.id, telegramId);
    return;
  }

  // Multiple drawn groups - let user select
  const keyboard = new InlineKeyboard();
  for (const membership of drawnGroups) {
    keyboard.text(`🎁 ${membership.group.name}`, `reveal_group:${membership.group.id}`);
    keyboard.row();
  }

  await ctx.reply("Оберіть групу, щоб побачити своє призначення:", { reply_markup: keyboard });
}

export async function showAssignment(
  ctx: BotContext,
  groupId: string,
  telegramId: string
): Promise<void> {
  const assignment = await ctx.services.drawService.getAssignmentDetails(groupId, telegramId);

  if (!assignment) {
    await ctx.reply("Не вдалося знайти ваше призначення. Можливо, жеребкування ще не відбулось.");
    return;
  }

  const group = await ctx.services.groupService.getGroupById(groupId);

  let message = `🎅 <b>Ваше призначення Таємного Санти</b>\n<b>Група:</b> ${escapeHtml(group?.name ?? "")}\n\nВи даруєте подарунок: <b>${escapeHtml(assignment.receiver.displayName)}</b>`;

  if (assignment.wishlist.length > 0) {
    message += "\n\n<b>Список бажань:</b>\n";
    message += assignment.wishlist
      .map((item, i) => {
        let line = `${i + 1}. ${escapeHtml(item.item)}`;
        if (item.url) {
          line += ` <a href="${escapeHtml(item.url)}">посилання</a>`;
        }
        return line;
      })
      .join("\n");
  } else {
    message += "\n\n<i>Список бажань порожній.</i>";
  }

  if (group?.budget) {
    message += `\n\n<b>Бюджет:</b> ${escapeHtml(group.budget)}`;
  }

  await ctx.reply(message, {
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
  });
}

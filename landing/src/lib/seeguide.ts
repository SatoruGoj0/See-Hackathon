import type { Mode } from "./see";

export const TOPICS: Record<Mode, string[]> = {
  friendship: [
    "What is a small thing that always makes your day better?",
    "Which place in your city do you wish more people knew about?",
    "What hobby would you pick up if time and money were no issue?",
    "What is the best meal you have had this month?",
    "Describe your perfect lazy Sunday in three words.",
    "What song have you had on repeat lately?",
  ],
  collaboration: [
    "What is one skill you could teach this group in 15 minutes?",
    "What problem do you wish someone would finally solve?",
    "Share a project you are proud of and what you learned from it.",
    "If this Space built one thing together in a month, what should it be?",
    "What tool or app changed how you work this year?",
    "Where do you want feedback right now?",
  ],
};

export const ENCOURAGEMENT: Record<Mode, string[]> = {
  friendship: [
    "Groups that suggest a first meetup in the first week stay in touch far longer. Pick a café.",
    "A short voice of curiosity goes a long way: ask someone a follow-up question today.",
    "Everyone here is a little nervous too. A simple hello is enough.",
  ],
  collaboration: [
    "Momentum beats perfection. Agree on one tiny deliverable for this week.",
    "Name the skills in the room. Complementary strengths are why you were grouped.",
    "Set a 30-minute call and leave it with one clear next step.",
  ],
};

export const WOULD_YOU_RATHER: [string, string][] = [
  ["Explore a new city every month", "Know every corner of your home city"],
  ["Have a weekly dinner club", "Have a monthly weekend trip"],
  ["Build a startup with friends", "Join a big company with great mentors"],
  ["Learn three languages a little", "Master one language fully"],
  ["Always know the best café nearby", "Always know the best hiking trail nearby"],
];

export function pick<T>(list: T[], seed: number): T {
  return list[Math.abs(seed) % list.length]!;
}

export function daySeed() {
  return Math.floor(Date.now() / 86_400_000);
}

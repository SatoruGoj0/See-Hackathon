// SEE Guide's conversation starters, nudges and "Would you rather" questions, in each language.
// Every language has the same number of items in the same order (checked in i18n.test.ts).
import type { Lang } from "@/i18n";
import type { Mode } from "./see";

export const TOPICS: Record<Lang, Record<Mode, string[]>> = {
  en: {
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
  },
  ka: {
    friendship: [
      "რა პატარა რამ გიკეთებს ყოველთვის დღეს?",
      "შენს ქალაქში რომელი ადგილის შესახებ გინდა, რომ მეტმა ადამიანმა იცოდეს?",
      "რომელ ჰობის დაიწყებდი, დრო და ფული რომ არ იყოს პრობლემა?",
      "რა იყო ამ თვეში ყველაზე გემრიელი კერძი, რაც გიჭამია?",
      "აღწერე შენი იდეალური ზარმაცი კვირა სამი სიტყვით.",
      "რომელ სიმღერას უსმენ ბოლო დროს განუწყვეტლივ?",
    ],
    collaboration: [
      "რომელ უნარს ასწავლიდი ამ ჯგუფს 15 წუთში?",
      "რომელი პრობლემა გინდა, რომ ვინმემ ბოლოს და ბოლოს გადაჭრას?",
      "გაგვიზიარე პროექტი, რომლითაც ამაყობ, და რა ისწავლე მისგან.",
      "ეს Space ერთ თვეში ერთად რომ რამეს ქმნიდეს, რა უნდა იყოს ის?",
      "რომელმა ხელსაწყომ ან აპმა შეცვალა შენი მუშაობა წელს?",
      "რაზე გჭირდება ახლა უკუკავშირი?",
    ],
  },
  ru: {
    friendship: [
      "Какая мелочь всегда делает твой день лучше?",
      "О каком месте в твоём городе стоило бы знать большему числу людей?",
      "Каким хобби тебе хотелось бы заняться, если бы время и деньги не были проблемой?",
      "Какое блюдо было для тебя самым вкусным в этом месяце?",
      "Опиши своё идеальное ленивое воскресенье тремя словами.",
      "Какую песню ты в последнее время слушаешь на повторе?",
    ],
    collaboration: [
      "Какому навыку ты можешь научить эту группу за 15 минут?",
      "Какую проблему, по-твоему, кто-то наконец должен решить?",
      "Расскажи о проекте, которым гордишься, и чему он тебя научил.",
      "Если бы этот Space за месяц сделал что-то вместе, что бы это было?",
      "Какой инструмент или приложение изменили твою работу в этом году?",
      "По какому вопросу тебе сейчас нужна обратная связь?",
    ],
  },
};

export const ENCOURAGEMENT: Record<Lang, Record<Mode, string[]>> = {
  en: {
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
  },
  ka: {
    friendship: [
      "ჯგუფები, რომლებიც პირველ კვირაში გეგმავენ შეხვედრას, გაცილებით დიდხანს ინარჩუნებენ კავშირს. აირჩიეთ კაფე.",
      "ცოტა ცნობისმოყვარეობა ბევრს ცვლის: დღეს ვინმეს დაუსვი დამატებითი კითხვა.",
      "აქ ყველა ცოტათი ღელავს. უბრალო „გამარჯობა“ საკმარისია.",
    ],
    collaboration: [
      "მოძრაობა სრულყოფილებაზე მნიშვნელოვანია. შეთანხმდით ამ კვირის ერთ პატარა შედეგზე.",
      "დაასახელეთ ჯგუფში არსებული უნარები. თქვენ სწორედ ერთმანეთის შემავსებელი ძლიერი მხარეების გამო გაგაერთიანეს.",
      "დანიშნეთ 30-წუთიანი ზარი და დაასრულეთ ის ერთი მკაფიო შემდეგი ნაბიჯით.",
    ],
  },
  ru: {
    friendship: [
      "Группы, которые договариваются о встрече в первую неделю, общаются гораздо дольше. Выберите кафе.",
      "Немного любопытства многое меняет: задай кому-нибудь уточняющий вопрос сегодня.",
      "Здесь все тоже немного волнуются. Простого «привет» достаточно.",
    ],
    collaboration: [
      "Движение важнее идеала. Договоритесь об одном маленьком результате на эту неделю.",
      "Назовите навыки, которые есть в группе. Вас объединили именно потому, что вы дополняете друг друга.",
      "Назначьте 30-минутный созвон и закончите его одним понятным следующим шагом.",
    ],
  },
};

export const WOULD_YOU_RATHER: Record<Lang, [string, string][]> = {
  en: [
    ["Explore a new city every month", "Know every corner of your home city"],
    ["Have a weekly dinner club", "Have a monthly weekend trip"],
    ["Build a startup with friends", "Join a big company with great mentors"],
    ["Learn three languages a little", "Master one language fully"],
    ["Always know the best café nearby", "Always know the best hiking trail nearby"],
  ],
  ka: [
    ["ყოველთვე ახალი ქალაქის აღმოჩენა", "მშობლიური ქალაქის ყველა კუთხის ცოდნა"],
    ["ყოველკვირეული სადილის კლუბი", "ყოველთვიური შაბათ-კვირის მოგზაურობა"],
    ["სტარტაპის შექმნა მეგობრებთან ერთად", "დიდ კომპანიაში მუშაობა კარგ მენტორებთან"],
    ["სამი ენის ცოტ-ცოტა სწავლა", "ერთი ენის სრულყოფილად ფლობა"],
    ["ყოველთვის იცოდე ახლომდებარე საუკეთესო კაფე", "ყოველთვის იცოდე ახლომდებარე საუკეთესო სალაშქრო ბილიკი"],
  ],
  ru: [
    ["Каждый месяц открывать новый город", "Знать каждый уголок родного города"],
    ["Еженедельный ужин с друзьями", "Поездка на выходные раз в месяц"],
    ["Запустить стартап с друзьями", "Работать в большой компании с сильными наставниками"],
    ["Немного знать три языка", "В совершенстве владеть одним"],
    ["Всегда знать лучшее кафе поблизости", "Всегда знать лучшую тропу для похода поблизости"],
  ],
};

export function pick<T>(list: T[], seed: number): T {
  return list[Math.abs(seed) % list.length]!;
}

export function daySeed() {
  return Math.floor(Date.now() / 86_400_000);
}

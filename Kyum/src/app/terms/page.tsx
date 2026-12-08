import type { Metadata } from "next";
import { LegalDoc, type Section } from "@/components/legal/LegalDoc";
import { staticMeta } from "@/lib/seo";

export const metadata: Metadata = staticMeta({
  title: "Foydalanish shartlari",
  description: "Kyum platformasidan foydalanish shartlari: hisob, litsenziya, cheklovlar va javobgarlik.",
  keywords: ["foydalanish shartlari", "terms of service", "kyum qoidalari"],
  path: "/terms",
  image: "/og/route-terms.png",
});

const SECTIONS: Section[] = [
  {
    heading: "1. Umumiy qoidalar",
    body: [
      "Kyum — musiqa tinglash platformasi. Xizmatdan foydalanishni boshlash orqali ushbu shartlarga rozilik bildirasiz. Agar shartlar sizga mos kelmasa, platformadan foydalanishni to'xtating.",
      "Xizmat vaqtincha yopilishi, saqlanishi yoki o'zgartirilishi mumkin; pullik rejalar hozircha mavjud emas.",
    ],
  },
  {
    heading: "2. Hisobingiz",
    body: [
      "Ro'yxatdan o'tishda to'g'ri email manzil va xavfsiz parol ko'rsatasiz. Hisobingiz ostida barcha harakatlar uchun siz javobgar hisoblanasiz.",
      "Parolni uchinchi shaxslar bilan bo'lishmang. Hisobingizga kirishda shubha bo'lsa, darhol parolni o'zgartiring.",
      "Bir qurilmada qayta kirish eski token o'rniga yangisini beradi — bu sizning xavfsizligingiz uchun.",
    ],
  },
  {
    heading: "3. Litsenziya va tarkib",
    body: [
      "Platformadagi musiqa va boshqa tarkib egalarining huquqlari himoyalanadi. Siz faqat shaxsiy, notijorat maqsadlarda tinglash huquqiga ega bo'lasiz.",
      "Tarkibni yuklab olish, qayta tarqatish, sotish yoki boshqa usulda ko'paytirish taqiqlanadi.",
      "Talab (so'rov) funksiyasi orqali qo'shilgan tarkib ham ushbu qoidalarga bo'ysunadi.",
    ],
  },
  {
    heading: "4. Foydalanish cheklovlari",
    body: [
      "Platformani buzish, yuklash tizimini sun'iy ravishda to'ldirish, boshqa foydalanuvchilarga xavar keltirish taqiqlanadi.",
      "Avtomatik skriptlar orqali katta hajmdagi ma'lumot olish cheklangan; chegaradan oshsa, so'rovlar vaqtincha to'xtatilishi mumkin.",
    ],
  },
  {
    heading: "5. Javobgarlik",
    body: [
      "Xizmat \"qanday bo'lsa shunday\" taqdim etiladi. Uzilishlar, ma'lumot yo'qolishi yoki uchinchi tomon tarkibi uchun javobgarlik qonunda ruxsat etilgan chegarada cheklanadi.",
      "Shartlar o'zgartirilsa, yangi versiya shu sahifada e'lon qilinadi va platformadan davom etish yangi versiyaga rozilik bildiradi.",
    ],
  },
  {
    heading: "6. Aloqa",
    body: ["Savollar uchun: platforma administratoriga yozing (profil sahifasidagi admin bilan bog'lanish orqali)."],
  },
];

export default function TermsPage() {
  return <LegalDoc title="Foydalanish shartlari" updated="2026-12-08" sections={SECTIONS} />;
}

import type { Metadata } from "next";
import { LegalDoc, type Section } from "@/components/legal/LegalDoc";
import { staticMeta } from "@/lib/seo";

export const metadata: Metadata = staticMeta({
  title: "Maxfiylik siyosati",
  description: "Kyum nima ma'lumot yig'adi, nima uchun va uni qanday boshqarish mumkin.",
  keywords: ["maxfiylik siyosati", "privacy policy", "shaxsiy ma'lumotlar"],
  path: "/privacy",
  image: "/og/route-privacy.png",
});

const SECTIONS: Section[] = [
  {
    heading: "1. Yig'iladigan ma'lumotlar",
    body: [
      "Sessiya: har bir tashrif anonim sessiya raqamiga ega bo'ladi — u faqat so'rovlarni ishlatish uchun, shaxsni aniqlashsiz ishlatiladi.",
      "Hisob: ro'yxatdan o'tishda email va parol (xashlanadi) saqlanadi; ixtiyoriy ko'rsatgan ismingiz va avatar.",
      "Tinglash tarixi: qaysi treklar qachon eshitilgani — mikslar va tavsiyalar shundan shakllanadi.",
      "Qurilma: qayta kirishni barqaror qilish uchun tasodifiy qurilma belgisi (login paytida yuboriladi).",
    ],
  },
  {
    heading: "2. Ma'lumotlardan foydalanish",
    body: [
      "Tarix va yoqqanlar — shaxsiy kutubxonangizni saqlash va \"Siz uchun\" mikslarini yaratish uchun.",
      "Qidiruv so'rovlari — qidiruv tarixini ko'rsatish va xizmat sifatini oshirish uchun.",
      "Texnik jurnallar — xizmat ishlashini kuzatish va xatolarni tuzatish uchun.",
    ],
  },
  {
    heading: "3. Uchinchi tomonlar",
    body: [
      "Ma'lumotlaringiz sotilmaydi va reklama uchun sotilmaydi.",
      "Audio tarkib tashqi manbalardan olinadi; ularning maxfiylik siyosati uchun manbalar javobgar.",
      "Hujjatlashtirilgan talablar bo'yicha ma'lumot huquqni muhofaza qilish organlariga ochilishi mumkin.",
    ],
  },
  {
    heading: "4. Xavfsizlik",
    body: [
      "Parollar xashlanadi; sessiya va hisob tokenlari muddati bilan ishlaydi.",
      "Ulanishlar TLS orqali; server tomonida kirishlar cheklangan (rate limit).",
    ],
  },
  {
    heading: "5. Boshqarish huquqlaringiz",
    body: [
      "Profil sahifasidan hisobingizni o'chirish mumkin — tarix, pleylistlar va so'rovlar birga o'chadi.",
      "Sozlamalardan lokal tarixni tozalash mumkin (hisobsiz foydalanuvchi uchun yagona yo'l).",
      "Ma'lumotlaringiz haqida savol yoki so'rov bo'lsa, administratorga murojaat qiling.",
    ],
  },
  {
    heading: "6. O'zgarishlar",
    body: ["Siyosat yangilansa, yangi matn shu sahifada e'lon qilinadi. Oxirgi tahrir: 2026-12-08."],
  },
];

export default function PrivacyPage() {
  return <LegalDoc title="Maxfiylik siyosati" updated="2026-12-08" sections={SECTIONS} />;
}

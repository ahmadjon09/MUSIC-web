import ru from '../../../client/src/locales/ru.json';
import uz from '../../../client/src/locales/uz.json';
import type { Language } from '../core/model';

// Shorter labels for the tab bar and copy specific to on-device playback.
const mobile: Record<string, [string, string]> = {
  'Home': ['Asosiy', 'Главная'],
  'Listen': ['Aniqlash', 'Слушать'],
  'A sound for every mood.': ['Har kayfiyatga\nmos musiqa.', 'Музыка под\nнастроение.'],
  'Daily mix': ['Kun miksi', 'Микс дня'],
  'Listen now': ['Tinglash', 'Слушать'],
  'Chill mood': ['Sokin', 'Чилл'],
  'See all': ['Barchasi', 'Все'],
  'Trending now': ['Trendda', 'В тренде'],
  'Picked for you': ['Siz uchun', 'Для вас'],
  'Charts': ['Xit-parad', 'Чарт'],
  'Top tracks': ['Top treklar', 'Топ треков'],
  'Search by title or artist': ['Qo‘shiq yoki ijrochi', 'Трек или исполнитель'],
  'No matches': ['Hech narsa topilmadi', 'Ничего не найдено'],
  'Tracks': ['Treklar', 'Треки'],
  'Searching…': ['Qidirilmoqda…', 'Идёт поиск…'],
  'Play all': ['Tinglash', 'Включить'],
  'Liked songs': ['Sevimlilar', 'Любимые'],
  'Downloads': ['Yuklamalar', 'Загрузки'],
  'Downloaded': ['Yuklangan', 'Загружено'],
  'Remove download': ['Yuklamani o‘chirish', 'Удалить загрузку'],
  'Download for offline': ['Oflayn tinglash uchun yuklash', 'Скачать для офлайн-прослушивания'],
  'Save music here to listen without internet.': ['Internetsiz tinglash uchun qo‘shiqlarni yuklab oling.', 'Скачайте музыку, чтобы слушать без интернета.'],
  'Connect to the internet to download music.': ['Yuklash uchun internetga ulaning.', 'Для загрузки подключитесь к интернету.'],
  'Saved for offline listening.': ['Oflayn tinglash uchun saqlandi.', 'Теперь можно слушать без сети.'],
  'Download failed. Check your connection and free space.': ['Yuklab bo‘lmadi. Internetni va bo‘sh joyni tekshiring.', 'Не удалось скачать. Проверьте сеть и свободное место.'],
  'Could not save changes on this device.': ['O‘zgarishlar saqlanmadi. Bo‘sh joyni tekshiring.', 'Не удалось сохранить изменения. Проверьте свободное место.'],
  'Playback failed. Tap play to retry.': ['Ijro to‘xtadi. Qayta tinglash uchun ijro tugmasini bosing.', 'Ошибка воспроизведения. Нажмите, чтобы повторить.'],
  'This song is not on this device.': ['Bu qo‘shiq qurilmaga yuklanmagan.', 'Этот трек не загружен.'],
  'This track is unavailable.': ['Bu trek hozir mavjud emas.', 'Трек сейчас недоступен.'],
  'Try again in a moment.': ['Birozdan keyin qayta urinib ko‘ring.', 'Повторите чуть позже.'],
  'You are offline': ['Internet yo‘q', 'Вы не в сети'],
  'Offline search': ['Yuklamalar bo‘yicha qidiruv', 'Поиск среди загрузок'],
  'Playlist name': ['Pleylist nomi', 'Название плейлиста'],
  'Remove from playlist': ['Pleylistdan olib tashlash', 'Убрать из плейлиста'],
  'Show artist': ['Ijrochiga o‘tish', 'К исполнителю'],
  'Link copied': ['Havola nusxalandi', 'Ссылка скопирована'],
  'Seek': ['Ijro nuqtasi', 'Перемотка'],
  'No lyrics for this song.': ['Bu qo‘shiqning matni yo‘q.', 'Текста этой песни нет.'],
  'Syncing…': ['Sinxronlanmoqda…', 'Синхронизация…'],
  'Saved on this device': ['Qurilmada saqlandi', 'Сохранено на устройстве'],
  'Sync now': ['Sinxronlash', 'Синхронизировать'],
  'Auto': ['Avto', 'Авто'],
  'System': ['Tizim', 'Система'],
  'Theme': ['Mavzu', 'Тема'],
  'Settings': ['Sozlamalar', 'Настройки'],
  'Please sign in again.': ['Hisobga qaytadan kiring.', 'Войдите снова.'],
  'Your music on every device': ['Musiqangiz barcha qurilmalarda', 'Музыка на всех устройствах'],
  'Sync your likes, playlists and listening history with the website. Downloads stay on this device.': ['Sevimlilar, pleylistlar va tinglash tarixi sayt bilan sinxronlanadi. Yuklamalar shu qurilmada qoladi.', 'Любимые треки, плейлисты и история синхронизируются с сайтом. Загрузки остаются на устройстве.'],
  'Your saved music will be available when you sign back in.': ['Saqlangan musiqangiz hisobga qayta kirganingizda ko‘rinadi.', 'Ваша музыка будет доступна, когда вы войдёте снова.'],
  'I accept the Terms and Privacy Policy.': ['Shartlar va maxfiylik siyosatiga roziman.', 'Я принимаю условия и политику конфиденциальности.'],
  'Enter a valid email and password.': ['Email va parolni to‘g‘ri kiriting.', 'Введите почту и пароль.'],
  'Password must be at least 8 characters.': ['Parol kamida 8 belgidan iborat bo‘lsin.', 'Не меньше 8 символов в пароле.'],
  'Check your password or email.': ['Parol yoki emailni tekshiring.', 'Проверьте пароль или почту.'],
  'Email already in use.': ['Bu email bilan hisob allaqachon mavjud.', 'Эта почта уже используется.'],
  'Account unavailable.': ['Hisobga kirish cheklangan.', 'Аккаунт недоступен.'],
  'Show password': ['Parolni ko‘rsatish', 'Показать пароль'],
  'Hide password': ['Parolni yashirish', 'Скрыть пароль'],
  'Deletion removes your account, library and downloads from this device. This cannot be undone. Enter your password to confirm.': ['Hisob va kutubxona serverdan, yuklamalar esa shu qurilmadan o‘chadi. Buni ortga qaytarib bo‘lmaydi. Tasdiqlash uchun parolingizni kiriting.', 'Аккаунт и медиатека будут удалены с сервера, загрузки с этого устройства. Восстановить их нельзя. Подтвердите паролем.'],
  'What’s playing?': ['Qaysi qo‘shiq yangrayapti?', 'Что сейчас играет?'],
  'Tap to identify': ['Aniqlashni boshlash', 'Начать распознавание'],
  'Listening…': ['Tinglanmoqda…', 'Слушаю…'],
  'Microphone access is off. You can still search by name.': ['Mikrofon ruxsati yo‘q. Nomi orqali qidirishingiz mumkin.', 'Микрофон недоступен. Можно найти трек по названию.'],
  'KYUM will record 8 seconds of sound, send it for identification and delete the clip. Only record with permission.': ['KYUM mikrofondan 8 soniya ovoz yozadi, aniqlash uchun serverga yuboradi va yozuvni o‘chiradi. Faqat ruxsat bilan yozing.', 'KYUM запишет 8 секунд звука, отправит для распознавания и удалит запись. Записывайте только с разрешения.'],
};

export function translator(language: Language) {
  const messages: Record<string, string> = language === 'uz' ? uz : ru;
  return (key: string) => {
    if (language === 'en') return key;
    return mobile[key]?.[language === 'uz' ? 0 : 1] ?? messages[key] ?? key;
  };
}

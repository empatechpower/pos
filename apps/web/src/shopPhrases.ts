/** Translations for the shop's sentences. Each English phrase maps to [ms, id, zh, ja, fr, de, ta]; English is the phrase itself.
 *  Names that come from the shop's own menu (items, descriptions) are not here: they are shown as the shop wrote them. */
export const PHRASES: Record<string, string[]> = {
 "Add your phone number to continue.": ["Tambah nombor telefon anda untuk meneruskan.", "Tambahkan nomor telepon Anda untuk melanjutkan.", "请填写手机号码以继续。", "続けるには電話番号を入力してください。", "Ajoutez votre numéro de téléphone pour continuer.", "Geben Sie Ihre Telefonnummer ein, um fortzufahren.", "தொடர உங்கள் தொலைபேசி எண்ணைச் சேர்க்கவும்."],
 "Add my details": ["Tambah butiran saya", "Tambahkan data saya", "填写我的资料", "情報を入力する", "Ajouter mes coordonnées", "Meine Daten eingeben", "என் விவரங்களைச் சேர்"],
 "Completed": ["Selesai", "Selesai", "已完成", "完了", "Terminée", "Abgeschlossen", "முடிந்தது"],
 "The shop will refund your payment.": ["Kedai akan memulangkan bayaran anda.", "Toko akan mengembalikan pembayaran Anda.", "店家会退还您的付款。", "お店がお支払いを返金します。", "Le restaurant remboursera votre paiement.", "Das Lokal erstattet Ihre Zahlung.", "கடை உங்கள் கட்டணத்தைத் திருப்பித் தரும்."],
 "Waiting for your payment": ["Menunggu bayaran anda", "Menunggu pembayaran Anda", "等待您付款", "お支払い待ち", "En attente de votre paiement", "Warten auf Ihre Zahlung", "உங்கள் கட்டணத்திற்காகக் காத்திருக்கிறோம்"],
 "Waiting for your payment. The shop gets your order once it is paid.": ["Menunggu bayaran anda. Kedai menerima pesanan anda selepas ia dibayar.", "Menunggu pembayaran Anda. Toko menerima pesanan Anda setelah dibayar.", "等待您付款。付款后，店家才会收到您的订单。", "お支払いをお待ちしています。お支払い後に注文がお店に届きます。", "En attente de votre paiement. Le restaurant reçoit votre commande une fois payée.", "Warten auf Ihre Zahlung. Das Lokal erhält Ihre Bestellung, sobald sie bezahlt ist.", "உங்கள் கட்டணத்திற்காகக் காத்திருக்கிறோம். செலுத்திய பிறகே கடைக்கு உங்கள் ஆர்டர் கிடைக்கும்."],
 "This order was not paid in time, so it was cancelled. Nothing was sent to the kitchen. Please order again.": ["Pesanan ini tidak dibayar dalam masa yang ditetapkan, jadi ia dibatalkan. Tiada apa-apa dihantar ke dapur. Sila pesan semula.", "Pesanan ini tidak dibayar tepat waktu, jadi dibatalkan. Tidak ada yang dikirim ke dapur. Silakan pesan lagi.", "此订单未在规定时间内付款，已取消，未送往厨房。请重新下单。", "時間内にお支払いがなかったため、この注文は取り消されました。厨房には送られていません。もう一度ご注文ください。", "Cette commande n’a pas été payée à temps et a été annulée. Rien n’a été envoyé en cuisine. Veuillez commander à nouveau.", "Diese Bestellung wurde nicht rechtzeitig bezahlt und daher storniert. Nichts ging an die Küche. Bitte bestellen Sie erneut.", "இந்த ஆர்டர் நேரத்திற்குள் செலுத்தப்படாததால் ரத்து செய்யப்பட்டது. சமையலறைக்கு எதுவும் அனுப்பப்படவில்லை. மீண்டும் ஆர்டர் செய்யவும்."],
 "Enter your phone number to place this order.": ["Masukkan nombor telefon anda untuk membuat pesanan ini.", "Masukkan nomor telepon Anda untuk membuat pesanan ini.", "请输入手机号码以提交此订单。", "注文するには電話番号を入力してください。", "Saisissez votre numéro de téléphone pour passer cette commande.", "Geben Sie Ihre Telefonnummer ein, um diese Bestellung aufzugeben.", "இந்த ஆர்டரைச் செய்ய உங்கள் தொலைபேசி எண்ணை உள்ளிடவும்."],
 "We bring your order to your table. Pay at the counter.": ["Kami menghantar pesanan ke meja anda. Bayar di kaunter.", "Kami mengantar pesanan ke meja Anda. Bayar di kasir.", "我们会把餐点送到您的桌位。请在柜台付款。", "ご注文はテーブルまでお持ちします。お支払いはカウンターでお願いします。", "Nous apportons votre commande à votre table. Payez au comptoir.", "Wir bringen Ihre Bestellung an den Tisch. Bezahlen Sie an der Kasse.", "உங்கள் ஆர்டரை மேசைக்குக் கொண்டு வருவோம். கவுண்டரில் செலுத்தவும்."],
 "Order number": ["Nombor pesanan", "Nomor pesanan", "订单号", "注文番号", "Numéro de commande", "Bestellnummer", "ஆர்டர் எண்"],
 "We bring your order to {t}.": ["Kami menghantar pesanan anda ke {t}.", "Kami mengantar pesanan Anda ke {t}.", "我们会把餐点送到{t}。", "ご注文は{t}へお持ちします。", "Nous apportons votre commande à {t}.", "Wir bringen Ihre Bestellung an {t}.", "உங்கள் ஆர்டரை {t}-க்குக் கொண்டு வருவோம்."],
 "Moved to another table? Tell us, so we bring your order to the right one.": ["Pindah ke meja lain? Beritahu kami supaya pesanan dihantar ke meja yang betul.", "Pindah meja? Beri tahu kami agar pesanan diantar ke meja yang benar.", "换桌了吗？请告诉我们，以便把餐点送到正确的桌位。", "席を移動しましたか？正しいテーブルへお持ちできるようお知らせください。", "Vous avez changé de table ? Dites-le-nous pour que nous servions la bonne.", "Tisch gewechselt? Sagen Sie es uns, damit wir an den richtigen Tisch liefern.", "வேறு மேசைக்கு மாறிவிட்டீர்களா? சரியான மேசைக்குக் கொண்டு வர எங்களிடம் சொல்லுங்கள்."],
 "Please pay by {t}, or the order is cancelled.": ["Sila bayar sebelum {t}, jika tidak pesanan dibatalkan.", "Harap bayar sebelum {t}, jika tidak pesanan dibatalkan.", "请在{t}前付款，否则订单将被取消。", "{t}までにお支払いください。過ぎると注文は取り消されます。", "Veuillez payer avant {t}, sinon la commande sera annulée.", "Bitte bis {t} bezahlen, sonst wird die Bestellung storniert.", "{t}-க்குள் செலுத்தவும், இல்லையெனில் ஆர்டர் ரத்து செய்யப்படும்."],
 "Make it a meal?": ["Jadikan set hidangan?", "Jadikan paket?", "升级为套餐？", "セットにしますか？", "En faire un menu ?", "Als Menü nehmen?", "செட் உணவாக மாற்றவா?"],
 "{item} comes in a set meal too.": ["{item} juga ada dalam set hidangan.", "{item} juga tersedia dalam paket.", "{item} 也有套餐可选。", "{item} はセットでもご注文いただけます。", "{item} existe aussi en menu.", "{item} gibt es auch als Menü.", "{item} செட் உணவாகவும் கிடைக்கும்."],
 "No thanks, just the {item}": ["Tidak, {item} sahaja", "Tidak, {item} saja", "不用了，只要{item}", "いいえ、{item}だけ", "Non merci, seulement {item}", "Nein danke, nur {item}", "வேண்டாம், {item} மட்டும்"],
 "Saved in your account": ["Disimpan dalam akaun anda", "Tersimpan di akun Anda", "已保存在您的账户中", "アカウントに保存済み", "Enregistré dans votre compte", "In Ihrem Konto gespeichert", "உங்கள் கணக்கில் சேமிக்கப்பட்டது"],
 "Table": ["Meja", "Meja", "桌子", "テーブル", "Table", "Tisch", "மேசை"],
 "Bar Tab": ["Bar", "Bar", "吧台", "バー", "Bar", "Bar", "பார்"],
 "Can I cancel my order?": [
  "Bolehkah saya membatalkan pesanan saya?",
  "Bisakah saya membatalkan pesanan saya?",
  "我可以取消订单吗？",
  "注文をキャンセルできますか？",
  "Puis-je annuler ma commande ?",
  "Kann ich meine Bestellung stornieren?",
  "என் ஆர்டரை ரத்து செய்ய முடியுமா?"
 ],
 "Only before you pay. From the Order Status screen you can cancel an unpaid order any time before preparation starts. Once an order is paid, it cannot be cancelled in the app.": [
  "Hanya sebelum anda membayar. Dari skrin Status Pesanan anda boleh membatalkan pesanan yang belum dibayar pada bila-bila masa sebelum penyediaan bermula. Pesanan yang telah dibayar tidak boleh dibatalkan dalam aplikasi.",
  "Hanya sebelum Anda membayar. Dari layar Status Pesanan, Anda dapat membatalkan pesanan yang belum dibayar kapan pun sebelum persiapan dimulai. Pesanan yang sudah dibayar tidak dapat dibatalkan di aplikasi.",
  "仅可在付款前取消。在订单状态页面，您可以在开始备餐前随时取消未付款的订单。订单一旦付款，便无法在应用内取消。",
  "お支払い前のみ可能です。注文状況画面から、調理開始前であれば未払いの注文をいつでもキャンセルできます。お支払い済みの注文はアプリ内でキャンセルできません。",
  "Uniquement avant de payer. Depuis l’écran Statut de la commande, vous pouvez annuler une commande non payée à tout moment avant le début de la préparation. Une commande payée ne peut pas être annulée dans l’application.",
  "Nur vor der Zahlung. Über den Bestellstatus-Bildschirm können Sie eine unbezahlte Bestellung jederzeit vor Beginn der Zubereitung stornieren. Eine bezahlte Bestellung kann in der App nicht storniert werden.",
  "கட்டணம் செலுத்துவதற்கு முன்பு மட்டுமே. ஆர்டர் நிலைத் திரையிலிருந்து, தயாரிப்பு தொடங்குவதற்கு முன் எந்த நேரத்திலும் செலுத்தப்படாத ஆர்டரை ரத்து செய்யலாம். கட்டணம் செலுத்திய ஆர்டரை செயலியில் ரத்து செய்ய முடியாது."
 ],
 "Address": [
  "Alamat",
  "Alamat",
  "地址",
  "住所",
  "Adresse",
  "Adresse",
  "முகவரி"
 ],
 "Add table": [
  "Tambah meja",
  "Tambah meja",
  "添加桌号",
  "テーブルを追加",
  "Ajouter une table",
  "Tisch hinzufügen",
  "மேசையைச் சேர்"
 ],
 "e.g. Table 12": [
  "cth. Meja 12",
  "mis. Meja 12",
  "例如 12 号桌",
  "例：テーブル12",
  "p. ex. Table 12",
  "z. B. Tisch 12",
  "எ.கா. மேசை 12"
 ],
 "Pickup counter": [
  "Kaunter ambilan",
  "Konter pengambilan",
  "取餐柜台",
  "受け取りカウンター",
  "Comptoir de retrait",
  "Abholtheke",
  "எடுக்கும் கவுண்டர்"
 ],
 "no table yet": [
  "belum ada meja",
  "belum ada meja",
  "尚未选择桌号",
  "テーブル未設定",
  "pas encore de table",
  "noch kein Tisch",
  "இன்னும் மேசை இல்லை"
 ],
 "Review order · {n} item": [
  "Semak pesanan · {n} item",
  "Tinjau pesanan · {n} item",
  "查看订单 · {n} 件",
  "注文を確認 · {n}点",
  "Vérifier · {n} article",
  "Bestellung prüfen · {n} Artikel",
  "ஆர்டரைப் பார் · {n} உருப்படி"
 ],
 "Review order · {n} items": [
  "Semak pesanan · {n} item",
  "Tinjau pesanan · {n} item",
  "查看订单 · {n} 件",
  "注文を確認 · {n}点",
  "Vérifier · {n} articles",
  "Bestellung prüfen · {n} Artikel",
  "ஆர்டரைப் பார் · {n} உருப்படிகள்"
 ],
 "Table number": [
  "Nombor meja",
  "Nomor meja",
  "桌号",
  "テーブル番号",
  "Numéro de table",
  "Tischnummer",
  "மேசை எண்"
 ],
 "Edit": [
  "Sunting",
  "Ubah",
  "编辑",
  "編集",
  "Modifier",
  "Ändern",
  "திருத்து"
 ],
 "Bin": [
  "Buang",
  "Hapus",
  "删除",
  "削除",
  "Supprimer",
  "Löschen",
  "அகற்று"
 ],
 "Redeem points": [
  "Tebus mata",
  "Tukar poin",
  "兑换积分",
  "ポイントを使う",
  "Utiliser des points",
  "Punkte einlösen",
  "புள்ளிகளைப் பயன்படுத்து"
 ],
 "Slide to choose how many points to use on this order.": [
  "Seret untuk memilih jumlah mata yang digunakan untuk pesanan ini.",
  "Geser untuk memilih jumlah poin yang dipakai untuk pesanan ini.",
  "滑动选择此订单要使用的积分数量。",
  "スライドして、この注文に使うポイント数を選びます。",
  "Faites glisser pour choisir le nombre de points à utiliser sur cette commande.",
  "Schieben Sie, um die Punkte für diese Bestellung zu wählen.",
  "இந்த ஆர்டருக்கு எத்தனை புள்ளிகளைப் பயன்படுத்த வேண்டும் என்பதை ஸ்லைடு செய்து தேர்ந்தெடுக்கவும்."
 ],
 "Your balance": [
  "Baki anda",
  "Saldo Anda",
  "您的余额",
  "保有ポイント",
  "Votre solde",
  "Ihr Guthaben",
  "உங்கள் இருப்பு"
 ],
 "Most this order can use": [
  "Maksimum untuk pesanan ini",
  "Maksimum untuk pesanan ini",
  "此订单最多可用",
  "この注文で使える最大",
  "Maximum pour cette commande",
  "Maximal für diese Bestellung",
  "இந்த ஆர்டருக்கு அதிகபட்சம்"
 ],
 "100 points = S$1 off. Any points you don't use stay in your balance.": [
  "100 mata = S$1 diskaun. Mata yang tidak digunakan kekal dalam baki anda.",
  "100 poin = diskon S$1. Poin yang tidak dipakai tetap di saldo Anda.",
  "100 积分 = 减 S$1。未使用的积分会保留在您的余额中。",
  "100ポイント = S$1引き。使わなかったポイントは残高に残ります。",
  "100 points = 1 S$ de réduction. Les points non utilisés restent dans votre solde.",
  "100 Punkte = S$1 Rabatt. Nicht genutzte Punkte bleiben auf Ihrem Konto.",
  "100 புள்ளிகள் = S$1 தள்ளுபடி. பயன்படுத்தாத புள்ளிகள் உங்கள் இருப்பில் இருக்கும்."
 ],
 "off this order": [
  "diskaun pesanan ini",
  "diskon pesanan ini",
  "此订单优惠",
  "この注文から割引",
  "de réduction sur cette commande",
  "Rabatt auf diese Bestellung",
  "இந்த ஆர்டருக்கு தள்ளுபடி"
 ],
 "Max": [
  "Maks",
  "Maks",
  "最多",
  "最大",
  "Max",
  "Max.",
  "அதிகபட்சம்"
 ],
 "Type an exact amount": [
  "Taip jumlah tepat",
  "Ketik jumlah tepat",
  "输入确切数量",
  "数値で入力",
  "Saisir un montant exact",
  "Genauen Betrag eingeben",
  "சரியான அளவை உள்ளிடு"
 ],
 "Use the most": [
  "Guna maksimum",
  "Pakai maksimum",
  "使用最多",
  "最大限使う",
  "Utiliser le maximum",
  "Maximum nutzen",
  "அதிகபட்சம் பயன்படுத்து"
 ],
 "off": [
  "diskaun",
  "diskon",
  "优惠",
  "引き",
  "de remise",
  "Rabatt",
  "தள்ளுபடி"
 ],
 "Points to redeem": [
  "Mata untuk ditebus",
  "Poin untuk ditukar",
  "要兑换的积分",
  "使うポイント",
  "Points à utiliser",
  "Einzulösende Punkte",
  "பயன்படுத்த வேண்டிய புள்ளிகள்"
 ],
 "Exact points to redeem": [
  "Jumlah mata tepat untuk ditebus",
  "Jumlah poin tepat untuk ditukar",
  "要兑换的确切积分",
  "使うポイント数（正確）",
  "Nombre exact de points",
  "Genaue Punktzahl",
  "சரியான புள்ளிகள்"
 ],
 "Points — 100 points = S$1 off": [
  "Mata — 100 mata = diskaun S$1",
  "Poin — 100 poin = diskon S$1",
  "积分 — 100 积分 = 减 S$1",
  "ポイント — 100ポイント = S$1引き",
  "Points — 100 points = 1 S$ de réduction",
  "Punkte — 100 Punkte = S$1 Rabatt",
  "புள்ளிகள் — 100 புள்ளிகள் = S$1 தள்ளுபடி"
 ],
 "{pts} points = {amt} off": [
  "{pts} mata = diskaun {amt}",
  "{pts} poin = diskon {amt}",
  "{pts} 积分 = 减 {amt}",
  "{pts}ポイント = {amt}引き",
  "{pts} points = {amt} de réduction",
  "{pts} Punkte = {amt} Rabatt",
  "{pts} புள்ளிகள் = {amt} தள்ளுபடி"
 ],
 "You chose {a} of the {b} points this order can use.": [
  "Anda memilih {a} daripada {b} mata yang boleh digunakan.",
  "Anda memilih {a} dari {b} poin yang bisa dipakai.",
  "您选择了 {a} 积分（此订单最多可用 {b}）。",
  "この注文で使える{b}ポイントのうち{a}ポイントを選択中です。",
  "Vous avez choisi {a} points sur les {b} utilisables.",
  "Sie nutzen {a} von {b} möglichen Punkten.",
  "இந்த ஆர்டரில் பயன்படுத்தக்கூடிய {b} புள்ளிகளில் {a} ஐத் தேர்ந்தெடுத்தீர்கள்."
 ],
 "You have {n} points. Using points redeems all you can use on this order.": [
  "Anda ada {n} mata. Menggunakan mata akan menebus semua yang boleh digunakan.",
  "Anda punya {n} poin. Memakai poin akan menukar semua yang bisa dipakai.",
  "您有 {n} 积分。使用积分将用尽此订单可用的全部积分。",
  "{n}ポイントあります。使うと、この注文で使える分をすべて利用します。",
  "Vous avez {n} points. Les utiliser applique tout ce qui est possible.",
  "Sie haben {n} Punkte. Es werden alle nutzbaren Punkte eingelöst.",
  "உங்களிடம் {n} புள்ளிகள் உள்ளன. பயன்படுத்தினால் இந்த ஆர்டருக்கு இயன்ற அனைத்தும் பயன்படும்."
 ],
 "You have {n} points ({min} needed to use them).": [
  "Anda ada {n} mata (perlu {min} untuk menggunakannya).",
  "Anda punya {n} poin (perlu {min} untuk memakainya).",
  "您有 {n} 积分（需要 {min} 才能使用）。",
  "{n}ポイントあります（利用には{min}ポイント必要）。",
  "Vous avez {n} points ({min} requis pour les utiliser).",
  "Sie haben {n} Punkte (ab {min} einlösbar).",
  "உங்களிடம் {n} புள்ளிகள் உள்ளன (பயன்படுத்த {min} தேவை)."
 ],
 "Back to Account": [
  "Kembali ke Akaun",
  "Kembali ke Akun",
  "返回账户",
  "アカウントに戻る",
  "Retour au compte",
  "Zurück zum Konto",
  "கணக்குக்குத் திரும்பு"
 ],
 "Notifications": [
  "Pemberitahuan",
  "Notifikasi",
  "通知",
  "通知",
  "Notifications",
  "Benachrichtigungen",
  "அறிவிப்புகள்"
 ],
 "Updates about your orders": [
  "Kemas kini tentang pesanan anda",
  "Pembaruan tentang pesanan Anda",
  "订单动态",
  "ご注文の更新情報",
  "Mises à jour de vos commandes",
  "Neuigkeiten zu Ihren Bestellungen",
  "உங்கள் ஆர்டர்கள் பற்றிய புதுப்பிப்புகள்"
 ],
 "Preferences": [
  "Keutamaan",
  "Preferensi",
  "偏好设置",
  "設定",
  "Préférences",
  "Einstellungen",
  "விருப்பங்கள்"
 ],
 "Language and email choices": [
  "Bahasa dan pilihan e-mel",
  "Bahasa dan pilihan email",
  "语言和邮件选项",
  "言語とメールの設定",
  "Langue et choix d'e-mails",
  "Sprache und E-Mail-Optionen",
  "மொழி மற்றும் மின்னஞ்சல் தேர்வுகள்"
 ],
 "Sign in to see updates about your orders.": [
  "Log masuk untuk melihat kemas kini pesanan anda.",
  "Masuk untuk melihat pembaruan pesanan Anda.",
  "登录后查看订单动态。",
  "サインインすると注文の更新情報が表示されます。",
  "Connectez-vous pour voir les mises à jour de vos commandes.",
  "Melden Sie sich an, um Neuigkeiten zu Ihren Bestellungen zu sehen.",
  "உங்கள் ஆர்டர் புதுப்பிப்புகளைக் காண உள்நுழையவும்."
 ],
 "No updates yet. Updates about your orders will show here.": [
  "Belum ada kemas kini. Kemas kini pesanan anda akan dipaparkan di sini.",
  "Belum ada pembaruan. Pembaruan pesanan Anda akan tampil di sini.",
  "暂无动态。订单动态会显示在这里。",
  "まだ更新はありません。注文の更新情報はここに表示されます。",
  "Aucune mise à jour. Les nouveautés de vos commandes s'afficheront ici.",
  "Noch keine Neuigkeiten. Hier erscheinen Updates zu Ihren Bestellungen.",
  "இன்னும் புதுப்பிப்புகள் இல்லை. உங்கள் ஆர்டர் புதுப்பிப்புகள் இங்கே காட்டப்படும்."
 ],
 "Auto-selects from your phone settings.": [
  "Dipilih automatik daripada tetapan telefon anda.",
  "Dipilih otomatis dari pengaturan ponsel Anda.",
  "根据手机设置自动选择。",
  "スマホの設定から自動で選ばれます。",
  "Choisie automatiquement d'après votre téléphone.",
  "Wird automatisch aus Ihren Telefoneinstellungen übernommen.",
  "உங்கள் தொலைபேசி அமைப்பிலிருந்து தானாகத் தேர்ந்தெடுக்கப்படும்."
 ],
 "Order updates": [
  "Kemas kini pesanan",
  "Pembaruan pesanan",
  "订单动态通知",
  "注文の更新",
  "Suivi de commande",
  "Bestell-Updates",
  "ஆர்டர் புதுப்பிப்புகள்"
 ],
 "Email me when my order is ready.": [
  "E-mel saya apabila pesanan siap.",
  "Email saya saat pesanan siap.",
  "订单备好时给我发邮件。",
  "注文の準備ができたらメールで知らせる。",
  "M'envoyer un e-mail quand ma commande est prête.",
  "E-Mail senden, wenn meine Bestellung fertig ist.",
  "என் ஆர்டர் தயாரானதும் மின்னஞ்சல் அனுப்பவும்."
 ],
 "Offers and news": [
  "Tawaran dan berita",
  "Penawaran dan berita",
  "优惠与资讯",
  "お得な情報とお知らせ",
  "Offres et actualités",
  "Angebote und Neuigkeiten",
  "சலுகைகள் மற்றும் செய்திகள்"
 ],
 "Email me about new items and offers.": [
  "E-mel saya tentang item baharu dan tawaran.",
  "Email saya tentang menu baru dan penawaran.",
  "向我发送新品和优惠邮件。",
  "新商品やお得な情報をメールで受け取る。",
  "M'envoyer les nouveautés et offres par e-mail.",
  "E-Mails zu Neuheiten und Angeboten senden.",
  "புதிய உருப்படிகள் மற்றும் சலுகைகள் பற்றி மின்னஞ்சல் அனுப்பவும்."
 ],
 "On": [
  "Hidup",
  "Aktif",
  "开",
  "オン",
  "Activé",
  "An",
  "இயக்கம்"
 ],
 "Off": [
  "Mati",
  "Nonaktif",
  "关",
  "オフ",
  "Désactivé",
  "Aus",
  "நிறுத்தம்"
 ],
 "Sign in to choose which emails you get.": [
  "Log masuk untuk memilih e-mel yang anda terima.",
  "Masuk untuk memilih email yang Anda terima.",
  "登录后选择要接收的邮件。",
  "サインインして受け取るメールを選択してください。",
  "Connectez-vous pour choisir vos e-mails.",
  "Melden Sie sich an, um E-Mails auszuwählen.",
  "எந்த மின்னஞ்சல்கள் வேண்டும் என்பதைத் தேர்ந்தெடுக்க உள்நுழையவும்."
 ],
 "Add an email address in Profile details to receive these.": [
  "Tambah alamat e-mel dalam Butiran profil untuk menerimanya.",
  "Tambahkan alamat email di Detail profil untuk menerimanya.",
  "请在个人资料中添加邮箱以接收这些邮件。",
  "メールを受け取るには、プロフィールにメールアドレスを追加してください。",
  "Ajoutez une adresse e-mail dans les détails du profil pour les recevoir.",
  "Fügen Sie in den Profildetails eine E-Mail-Adresse hinzu, um diese zu erhalten.",
  "இவற்றைப் பெற சுயவிவர விவரங்களில் மின்னஞ்சலைச் சேர்க்கவும்."
 ],
 "Loading…": [
  "Memuatkan…",
  "Memuat…",
  "加载中…",
  "読み込み中…",
  "Chargement…",
  "Wird geladen…",
  "ஏற்றுகிறது…"
 ],
 "Name, phone and email on this account": [
  "Nama, telefon dan e-mel akaun ini",
  "Nama, telepon, dan email akun ini",
  "此账户的姓名、电话和邮箱",
  "このアカウントの名前・電話・メール",
  "Nom, téléphone et e-mail de ce compte",
  "Name, Telefon und E-Mail dieses Kontos",
  "இந்தக் கணக்கின் பெயர், தொலைபேசி, மின்னஞ்சல்"
 ],
 "Help & support": [
  "Bantuan & sokongan",
  "Bantuan & dukungan",
  "帮助与支持",
  "ヘルプとサポート",
  "Aide et assistance",
  "Hilfe & Support",
  "உதவி & ஆதரவு"
 ],
 "FAQs and contacting the outlet": [
  "Soalan lazim dan hubungi cawangan",
  "FAQ dan hubungi gerai",
  "常见问题与联系门店",
  "よくある質問と店舗への連絡",
  "FAQ et contact du restaurant",
  "FAQ und Kontakt zur Filiale",
  "அடிக்கடி கேட்கப்படும் கேள்விகள் மற்றும் கடையைத் தொடர்பு கொள்ள"
 ],
 "How do I collect my order?": [
  "Bagaimana saya mengambil pesanan?",
  "Bagaimana cara mengambil pesanan?",
  "如何取餐？",
  "注文の受け取り方は？",
  "Comment retirer ma commande ?",
  "Wie hole ich meine Bestellung ab?",
  "என் ஆர்டரை எப்படி எடுப்பது?"
 ],
 "Your collection number is the last 5 digits of the phone number you ordered with. Watch for it on the counter screen.": [
  "Nombor ambilan anda ialah 5 digit terakhir nombor telefon yang digunakan. Lihat skrin kaunter.",
  "Nomor ambil Anda adalah 5 digit terakhir nomor telepon yang dipakai. Perhatikan layar konter.",
  "取餐号是您下单所用手机号的后 5 位数字。请留意柜台屏幕。",
  "受け取り番号は、注文時の電話番号の下5桁です。カウンターの画面でご確認ください。",
  "Votre numéro de retrait correspond aux 5 derniers chiffres de votre téléphone. Surveillez l'écran du comptoir.",
  "Ihre Abholnummer sind die letzten 5 Ziffern Ihrer Telefonnummer. Achten Sie auf den Bildschirm am Tresen.",
  "உங்கள் எடுக்கும் எண் நீங்கள் பயன்படுத்திய தொலைபேசி எண்ணின் கடைசி 5 இலக்கங்கள். கவுண்டர் திரையைப் பாருங்கள்."
 ],
 "Members earn points on every order. 100 points = S$1 off a later order — apply points in the Bag before you check out.": [
  "Ahli mendapat mata pada setiap pesanan. 100 mata = diskaun S$1 untuk pesanan akan datang — gunakan mata di Beg sebelum bayar.",
  "Anggota mendapat poin di setiap pesanan. 100 poin = diskon S$1 untuk pesanan berikutnya — pakai poin di Tas sebelum membayar.",
  "会员每笔订单都可赚取积分。100 积分 = 下次订单减 S$1 — 结账前在购物袋中使用积分。",
  "会員は注文ごとにポイントが貯まります。100ポイント = 次回S$1引き。お会計前にバッグでポイントを使ってください。",
  "Les membres gagnent des points à chaque commande. 100 points = 1 S$ de réduction — appliquez-les dans le panier avant de payer.",
  "Mitglieder sammeln bei jeder Bestellung Punkte. 100 Punkte = S$1 Rabatt — lösen Sie Punkte vor der Zahlung in der Tasche ein.",
  "உறுப்பினர்கள் ஒவ்வொரு ஆர்டருக்கும் புள்ளிகள் பெறுவார்கள். 100 புள்ளிகள் = S$1 தள்ளுபடி — பணம் செலுத்தும் முன் பையில் பயன்படுத்தவும்."
 ],
 "Still need help? Please ask at the counter and we will sort it out.": [
  "Masih perlukan bantuan? Sila tanya di kaunter dan kami akan membantu.",
  "Masih butuh bantuan? Silakan tanya di konter, kami akan membantu.",
  "还需要帮助？请到柜台询问，我们会为您处理。",
  "まだお困りですか？カウンターでお声がけください。",
  "Besoin d'aide ? Demandez au comptoir, nous vous aiderons.",
  "Noch Fragen? Fragen Sie am Tresen, wir helfen gern.",
  "இன்னும் உதவி வேண்டுமா? கவுண்டரில் கேளுங்கள், நாங்கள் உதவுவோம்."
 ],
 "Save changes": [
  "Simpan perubahan",
  "Simpan perubahan",
  "保存更改",
  "変更を保存",
  "Enregistrer",
  "Änderungen speichern",
  "மாற்றங்களைச் சேமி"
 ],
 "Saved.": [
  "Disimpan.",
  "Tersimpan.",
  "已保存。",
  "保存しました。",
  "Enregistré.",
  "Gespeichert.",
  "சேமிக்கப்பட்டது."
 ],
 "Couldn't save. Please try again.": [
  "Tidak dapat disimpan. Sila cuba lagi.",
  "Gagal menyimpan. Silakan coba lagi.",
  "无法保存，请重试。",
  "保存できませんでした。もう一度お試しください。",
  "Échec de l'enregistrement. Réessayez.",
  "Speichern fehlgeschlagen. Bitte erneut versuchen.",
  "சேமிக்க முடியவில்லை. மீண்டும் முயற்சிக்கவும்."
 ],
 "No orders yet.": [
  "Belum ada pesanan.",
  "Belum ada pesanan.",
  "暂无订单。",
  "まだ注文はありません。",
  "Aucune commande pour l'instant.",
  "Noch keine Bestellungen.",
  "இன்னும் ஆர்டர்கள் இல்லை."
 ],
 "Sign in to see your past orders.": [
  "Log masuk untuk melihat pesanan lepas.",
  "Masuk untuk melihat pesanan sebelumnya.",
  "登录后查看历史订单。",
  "サインインすると過去の注文が表示されます。",
  "Connectez-vous pour voir vos commandes passées.",
  "Melden Sie sich an, um frühere Bestellungen zu sehen.",
  "முந்தைய ஆர்டர்களைக் காண உள்நுழையவும்."
 ],
 "View my last order": [
  "Lihat pesanan terakhir saya",
  "Lihat pesanan terakhir saya",
  "查看我的上一笔订单",
  "直近の注文を見る",
  "Voir ma dernière commande",
  "Meine letzte Bestellung ansehen",
  "என் கடைசி ஆர்டரைப் பார்"
 ],
 "View my last order →": [
  "Lihat pesanan terakhir saya →",
  "Lihat pesanan terakhir saya →",
  "查看我的上一笔订单 →",
  "直近の注文を見る →",
  "Voir ma dernière commande →",
  "Meine letzte Bestellung ansehen →",
  "என் கடைசி ஆர்டரைப் பார் →"
 ],
 "See its status and items": [
  "Lihat status dan item",
  "Lihat status dan item",
  "查看状态和菜品",
  "状況と商品を確認",
  "Voir son statut et ses articles",
  "Status und Artikel ansehen",
  "நிலை மற்றும் உருப்படிகளைப் பார்"
 ],
 "{n} item": [
  "{n} item",
  "{n} item",
  "{n} 件",
  "{n}点",
  "{n} article",
  "{n} Artikel",
  "{n} உருப்படி"
 ],
 "{n} items": [
  "{n} item",
  "{n} item",
  "{n} 件",
  "{n}点",
  "{n} articles",
  "{n} Artikel",
  "{n} உருப்படிகள்"
 ],
 "Members earn points on every order and redeem them for money off. Sign up free to start earning.": [
  "Ahli mendapat mata pada setiap pesanan dan boleh menebusnya untuk diskaun. Daftar percuma untuk mula.",
  "Anggota mendapat poin di setiap pesanan dan bisa menukarnya jadi diskon. Daftar gratis untuk mulai.",
  "会员每笔订单都能赚取积分，并可兑换折扣。免费注册即可开始赚取。",
  "会員は注文ごとにポイントが貯まり、割引に使えます。無料登録で今すぐ始めましょう。",
  "Les membres gagnent des points à chaque commande et les échangent contre des réductions. Inscription gratuite.",
  "Mitglieder sammeln bei jeder Bestellung Punkte und lösen sie für Rabatt ein. Kostenlos registrieren.",
  "உறுப்பினர்கள் ஒவ்வொரு ஆர்டருக்கும் புள்ளிகள் பெற்று தள்ளுபடிக்குப் பயன்படுத்தலாம். இலவசமாகப் பதிவு செய்யுங்கள்."
 ],
 "& get {n} points": [
  "& dapat {n} mata",
  "& dapat {n} poin",
  "& 获得 {n} 积分",
  "& {n}ポイント獲得",
  "& gagnez {n} points",
  "& {n} Punkte sichern",
  "& {n} புள்ளிகள் பெறுங்கள்"
 ],
 "+{n}c each": [
  "+{n}c setiap satu",
  "+{n}c per buah",
  "每件 +{n} 分",
  "1点につき+{n}セント",
  "+{n} c l'unité",
  "+{n} c pro Stück",
  "ஒவ்வொன்றுக்கும் +{n}c"
 ],
 "Opening hours": [
  "Waktu operasi",
  "Jam buka",
  "营业时间",
  "営業時間",
  "Horaires d'ouverture",
  "Öffnungszeiten",
  "திறந்திருக்கும் நேரம்"
 ],
 "Call us": [
  "Hubungi kami",
  "Hubungi kami",
  "致电我们",
  "お電話ください",
  "Appelez-nous",
  "Rufen Sie uns an",
  "எங்களை அழைக்கவும்"
 ],
 "Choose your table": [
  "Pilih meja anda",
  "Pilih meja Anda",
  "请选择您的桌号",
  "テーブルを選択",
  "Choisissez votre table",
  "Tisch wählen",
  "உங்கள் மேசையைத் தேர்ந்தெடுக்கவும்"
 ],
 "Sign in with your phone to order": [
  "Log masuk dengan telefon anda untuk memesan",
  "Masuk dengan ponsel Anda untuk memesan",
  "请用手机号登录后下单",
  "電話番号でサインインして注文",
  "Connectez-vous avec votre téléphone pour commander",
  "Mit Ihrer Telefonnummer anmelden, um zu bestellen",
  "ஆர்டர் செய்ய உங்கள் தொலைபேசி மூலம் உள்நுழையவும்"
 ],
 "Your credit is not enough for this order. Please top up at the counter.": [
  "Kredit anda tidak mencukupi untuk pesanan ini. Sila tambah nilai di kaunter.",
  "Kredit Anda tidak cukup untuk pesanan ini. Silakan isi ulang di kasir.",
  "您的余额不足以支付此订单，请到柜台充值。",
  "クレジット残高が不足しています。カウンターでチャージしてください。",
  "Votre crédit est insuffisant pour cette commande. Veuillez le recharger au comptoir.",
  "Ihr Guthaben reicht für diese Bestellung nicht aus. Bitte am Tresen aufladen.",
  "இந்த ஆர்டருக்கு உங்கள் கிரெடிட் போதாது. கவுண்டரில் டாப் அப் செய்யவும்."
 ],
 "Your order is still being placed. Please wait a moment, then tap Pay again. You will not be charged twice.": [
  "Pesanan anda masih diproses. Sila tunggu sebentar, kemudian tekan Bayar semula. Anda tidak akan dicaj dua kali.",
  "Pesanan Anda masih diproses. Mohon tunggu sebentar, lalu ketuk Bayar lagi. Anda tidak akan dikenakan biaya dua kali.",
  "您的订单仍在处理中。请稍候，然后再次点按“付款”。不会重复扣款。",
  "注文を処理中です。少しお待ちいただき、もう一度お支払いをタップしてください。二重に請求されることはありません。",
  "Votre commande est en cours. Patientez un instant, puis appuyez de nouveau sur Payer. Vous ne serez pas débité deux fois.",
  "Ihre Bestellung wird noch aufgegeben. Bitte kurz warten und erneut auf Bezahlen tippen. Sie werden nicht doppelt belastet.",
  "உங்கள் ஆர்டர் இன்னும் பதிவாகிறது. சற்று காத்திருந்து மீண்டும் செலுத்து என்பதைத் தட்டவும். இரண்டு முறை கட்டணம் வசூலிக்கப்படாது."
 ],
 "Something changed on your order. Please check it and tap Pay again.": [
  "Sesuatu telah berubah pada pesanan anda. Sila semak dan tekan Bayar semula.",
  "Ada perubahan pada pesanan Anda. Silakan periksa dan ketuk Bayar lagi.",
  "您的订单有变动。请检查后再次点按“付款”。",
  "注文内容が変更されました。ご確認のうえ、もう一度お支払いをタップしてください。",
  "Votre commande a changé. Vérifiez-la et appuyez de nouveau sur Payer.",
  "An Ihrer Bestellung hat sich etwas geändert. Bitte prüfen und erneut auf Bezahlen tippen.",
  "உங்கள் ஆர்டரில் மாற்றம் உள்ளது. சரிபார்த்து மீண்டும் செலுத்து என்பதைத் தட்டவும்."
 ],
 "We lost the connection, so we cannot tell if your order went through. Tap Pay again: you will not be charged twice.": [
  "Sambungan terputus, jadi kami tidak pasti sama ada pesanan anda berjaya. Tekan Bayar semula: anda tidak akan dicaj dua kali.",
  "Koneksi terputus, jadi kami tidak tahu apakah pesanan Anda berhasil. Ketuk Bayar lagi: Anda tidak akan dikenakan biaya dua kali.",
  "连接中断，我们无法确认订单是否已提交。请再次点按“付款”：不会重复扣款。",
  "接続が切れたため、注文が完了したか確認できません。もう一度お支払いをタップしてください。二重に請求されることはありません。",
  "La connexion a été perdue, nous ne pouvons pas savoir si votre commande est passée. Appuyez de nouveau sur Payer : vous ne serez pas débité deux fois.",
  "Die Verbindung ist abgebrochen, wir wissen nicht, ob Ihre Bestellung angekommen ist. Tippen Sie erneut auf Bezahlen: Sie werden nicht doppelt belastet.",
  "இணைப்பு துண்டிக்கப்பட்டதால் உங்கள் ஆர்டர் சென்றதா எனத் தெரியவில்லை. மீண்டும் செலுத்து என்பதைத் தட்டவும்: இரண்டு முறை கட்டணம் வசூலிக்கப்படாது."
 ],
 "Texting is not available right now. Please ask a member of staff to approve you.": [
  "Menghantar teks tidak tersedia sekarang. Sila minta kakitangan meluluskan anda.",
  "Pengiriman teks sedang tidak tersedia. Silakan minta staf untuk menyetujui Anda.",
  "目前无法发送短信。请让店员为您确认。",
  "現在テキストは使えません。スタッフに承認を依頼してください。",
  "L'envoi de SMS n'est pas disponible. Demandez à un membre du personnel de vous valider.",
  "SMS ist gerade nicht verfügbar. Bitten Sie eine Mitarbeiterin oder einen Mitarbeiter um Freigabe.",
  "தற்போது உரைச் செய்தி கிடைக்கவில்லை. ஊழியரிடம் ஒப்புதல் கேளுங்கள்."
 ],
 "Text not arriving? Ask a member of staff to approve you.": [
  "Teks tidak sampai? Minta kakitangan meluluskan anda.",
  "Teks tidak masuk? Minta staf untuk menyetujui Anda.",
  "收不到短信？请让店员为您确认。",
  "テキストが届きませんか？スタッフに承認を依頼してください。",
  "Le SMS n'arrive pas ? Demandez à un membre du personnel de vous valider.",
  "Keine SMS angekommen? Bitten Sie eine Mitarbeiterin oder einen Mitarbeiter um Freigabe.",
  "உரைச் செய்தி வரவில்லையா? ஊழியரிடம் ஒப்புதல் கேளுங்கள்."
 ],
 "Paying with member credit": [
  "Bayar dengan kredit ahli",
  "Bayar dengan kredit anggota",
  "使用会员余额付款",
  "メンバークレジットで支払い",
  "Paiement avec le crédit membre",
  "Bezahlung mit Mitgliedsguthaben",
  "உறுப்பினர் கிரெடிட்டில் செலுத்துகிறீர்கள்"
 ],
 "{a} now → {b} after this order": [
  "{a} sekarang → {b} selepas pesanan ini",
  "{a} sekarang → {b} setelah pesanan ini",
  "当前 {a} → 本单后 {b}",
  "現在 {a} → 注文後 {b}",
  "{a} actuellement → {b} après cette commande",
  "{a} jetzt → {b} nach dieser Bestellung",
  "இப்போது {a} → இந்த ஆர்டருக்குப் பிறகு {b}"
 ],
 "Choose your table to continue.": [
  "Pilih meja anda untuk teruskan.",
  "Pilih meja Anda untuk melanjutkan.",
  "请先选择桌号再继续。",
  "続けるにはテーブルを選択してください。",
  "Choisissez votre table pour continuer.",
  "Wählen Sie Ihren Tisch, um fortzufahren.",
  "தொடர உங்கள் மேசையைத் தேர்ந்தெடுக்கவும்."
 ],
 "Move to {t}? Your order will be sent to {t}.": [
  "Pindah ke {t}? Pesanan anda akan dihantar ke {t}.",
  "Pindah ke {t}? Pesanan Anda akan dikirim ke {t}.",
  "换到 {t}？您的订单将送到 {t}。",
  "{t} に移動しますか？注文は {t} に届けられます。",
  "Changer pour {t} ? Votre commande sera envoyée à {t}.",
  "Zu {t} wechseln? Ihre Bestellung geht an {t}.",
  "{t} க்கு மாற வேண்டுமா? உங்கள் ஆர்டர் {t} க்கு அனுப்பப்படும்."
 ],
 "Enter your mobile number": [
  "Masukkan nombor mudah alih anda",
  "Masukkan nomor ponsel Anda",
  "输入您的手机号码",
  "携帯電話番号を入力",
  "Saisissez votre numéro de mobile",
  "Geben Sie Ihre Handynummer ein",
  "உங்கள் கைபேசி எண்ணை உள்ளிடவும்"
 ],
 "Ready to serve!": [
  "Sedia untuk dihidangkan!",
  "Siap disajikan!",
  "可以上菜了！",
  "お届けできます！",
  "Prêt à servir !",
  "Servierbereit!",
  "பரிமாறத் தயார்!"
 ],
 "Your order is going to be served to {t}.": [
  "Pesanan anda akan dihidangkan ke {t}.",
  "Pesanan Anda akan disajikan ke {t}.",
  "您的订单将送到 {t}。",
  "ご注文は {t} にお運びします。",
  "Votre commande va être servie à {t}.",
  "Ihre Bestellung wird zu {t} gebracht.",
  "உங்கள் ஆர்டர் {t} க்கு பரிமாறப்படும்."
 ],
 "in bag": [
  "dalam beg",
  "di tas",
  "已在购物袋",
  "バッグに入っています",
  "dans le panier",
  "in der Tasche",
  "பையில்"
 ],
 "Sign up to earn {n} points on this order": [
  "Daftar untuk dapat {n} mata bagi pesanan ini",
  "Daftar untuk dapat {n} poin dari pesanan ini",
  "注册即可从此订单赚取 {n} 积分",
  "登録するとこの注文で{n}ポイント獲得",
  "Inscrivez-vous pour gagner {n} points sur cette commande",
  "Registrieren und {n} Punkte für diese Bestellung sammeln",
  "இந்த ஆர்டரில் {n} புள்ளிகள் பெற பதிவு செய்யுங்கள்"
 ],
 "Sign up to earn points on this order": [
  "Daftar untuk dapat mata bagi pesanan ini",
  "Daftar untuk dapat poin dari pesanan ini",
  "注册即可从此订单赚取积分",
  "登録するとこの注文でポイント獲得",
  "Inscrivez-vous pour gagner des points sur cette commande",
  "Registrieren und Punkte für diese Bestellung sammeln",
  "இந்த ஆர்டரில் புள்ளிகள் பெற பதிவு செய்யுங்கள்"
 ],
 "Your stamp card": [
  "Kad setem anda",
  "Kartu stempel Anda",
  "您的集章卡",
  "スタンプカード",
  "Votre carte de tampons",
  "Ihre Stempelkarte",
  "உங்கள் முத்திரை அட்டை"
 ],
 "Coupons & points": [
  "Kupon & mata",
  "Kupon & poin",
  "优惠券与积分",
  "クーポンとポイント",
  "Coupons et points",
  "Gutscheine & Punkte",
  "கூப்பன்கள் & புள்ளிகள்"
 ],
 "Coupons & vouchers": [
  "Kupon & baucar",
  "Kupon & voucher",
  "优惠券与代金券",
  "クーポンとバウチャー",
  "Coupons et bons",
  "Gutscheine & Voucher",
  "கூப்பன்கள் & வவுச்சர்கள்"
 ],
 "Sign in to use your coupons & vouchers": [
  "Log masuk untuk guna kupon & baucar anda",
  "Masuk untuk memakai kupon & voucher Anda",
  "登录后使用您的优惠券与代金券",
  "サインインしてクーポン・バウチャーを使う",
  "Connectez-vous pour utiliser vos coupons et bons",
  "Melden Sie sich an, um Gutscheine zu nutzen",
  "கூப்பன்கள் & வவுச்சர்களைப் பயன்படுத்த உள்நுழையவும்"
 ],
 "You have no coupons right now.": [
  "Anda tiada kupon sekarang.",
  "Anda belum punya kupon.",
  "您目前没有优惠券。",
  "現在、利用できるクーポンはありません。",
  "Vous n'avez aucun coupon pour le moment.",
  "Sie haben derzeit keine Gutscheine.",
  "தற்போது உங்களிடம் கூப்பன்கள் இல்லை."
 ],
 "Coupons and vouchers": [
  "Kupon dan baucar",
  "Kupon dan voucher",
  "优惠券和代金券",
  "クーポンとバウチャー",
  "Coupons et bons",
  "Gutscheine und Voucher",
  "கூப்பன்கள் மற்றும் வவுச்சர்கள்"
 ],
 "Voucher & payment": [
  "Baucar & pembayaran",
  "Voucher & pembayaran",
  "代金券与付款",
  "バウチャーとお支払い",
  "Bon et paiement",
  "Voucher & Zahlung",
  "வவுச்சர் & கட்டணம்"
 ],
 "Coupons & vouchers from your wallet": [
  "Kupon & baucar dari dompet anda",
  "Kupon & voucher dari dompet Anda",
  "钱包中的优惠券与代金券",
  "ウォレットのクーポン・バウチャー",
  "Coupons et bons de votre portefeuille",
  "Gutscheine und Voucher aus Ihrer Wallet",
  "உங்கள் வாலட்டிலிருந்து கூப்பன்கள் & வவுச்சர்கள்"
 ],
 "Chosen at the payment step": [
  "Dipilih pada langkah pembayaran",
  "Dipilih di langkah pembayaran",
  "在付款步骤选择",
  "お支払いの手順で選択",
  "Choisi à l'étape de paiement",
  "Wird beim Bezahlen gewählt",
  "கட்டண படியில் தேர்ந்தெடுக்கப்படும்"
 ],
 "Charges & rewards": [
  "Caj & ganjaran",
  "Biaya & hadiah",
  "费用与奖励",
  "料金と特典",
  "Frais et récompenses",
  "Gebühren & Prämien",
  "கட்டணங்கள் & வெகுமதிகள்"
 ],
 "You'll earn 1 stamp for this order.": [
  "Anda akan dapat 1 setem untuk pesanan ini.",
  "Anda akan dapat 1 stempel dari pesanan ini.",
  "此订单可获得 1 个印章。",
  "この注文で1スタンプ獲得できます。",
  "Vous gagnerez 1 tampon pour cette commande.",
  "Für diese Bestellung erhalten Sie 1 Stempel.",
  "இந்த ஆர்டருக்கு 1 முத்திரை கிடைக்கும்."
 ],
 "Ready — {title}": [
  "Sedia — {title}",
  "Siap — {title}",
  "可兑换 — {title}",
  "利用可能 — {title}",
  "Prêt — {title}",
  "Bereit — {title}",
  "தயார் — {title}"
 ],
 "No items match your search.": [
  "Tiada padanan.",
  "Tidak ada yang cocok.",
  "没有匹配项。",
  "該当なし。",
  "Aucun résultat.",
  "Keine Treffer.",
  "பொருத்தம் இல்லை."
 ],
 "Placing your order…": [
  "Membuat pesanan anda…",
  "Memproses pesanan Anda…",
  "正在提交订单…",
  "注文を送信中…",
  "Envoi de votre commande…",
  "Bestellung wird aufgegeben…",
  "உங்கள் ஆர்டரை வைக்கிறது…"
 ],
 "Enter your phone number to place this order. For takeaway, your": [
  "Masukkan nombor telefon untuk membuat pesanan ini. Untuk bawa pulang,",
  "Masukkan nomor telepon untuk memesan. Untuk bawa pulang,",
  "输入手机号码以下单。外带时，您的",
  "注文には電話番号が必要です。テイクアウトの場合、",
  "Saisissez votre téléphone pour commander. À emporter, votre",
  "Geben Sie Ihre Telefonnummer ein, um zu bestellen. Zum Mitnehmen wird Ihre",
  "இந்த ஆர்டரை வைக்க தொலைபேசி எண்ணை உள்ளிடவும். எடுத்துச் செல்ல, உங்கள்"
 ],
 "collection number comes from this number": [
  "nombor ambilan diambil daripada nombor ini",
  "nomor ambil diambil dari nomor ini",
  "取餐号来自此号码",
  "受け取り番号はこの番号から決まります",
  "numéro de retrait vient de ce numéro",
  "Abholnummer aus dieser Nummer gebildet",
  "எடுக்கும் எண் இந்த எண்ணிலிருந்து வரும்"
 ],
 "— watch for it on the counter screen.": [
  "— lihat di skrin kaunter.",
  "— perhatikan di layar konter.",
  "— 请留意柜台屏幕。",
  "— カウンターの画面でご確認ください。",
  "— surveillez l'écran du comptoir.",
  "— achten Sie auf den Bildschirm am Tresen.",
  "— கவுண்டர் திரையைப் பாருங்கள்."
 ],
 "Name (optional)": [
  "Nama (pilihan)",
  "Nama (opsional)",
  "姓名（选填）",
  "お名前（任意）",
  "Nom (facultatif)",
  "Name (optional)",
  "பெயர் (விருப்பம்)"
 ],
 "That number doesn't look right.": [
  "Nombor itu nampaknya tidak betul.",
  "Nomor itu tampaknya tidak benar.",
  "该号码似乎不正确。",
  "その番号は正しくないようです。",
  "Ce numéro semble incorrect.",
  "Diese Nummer scheint nicht zu stimmen.",
  "அந்த எண் சரியாகத் தெரியவில்லை."
 ],
 "e.g. +65 9123 4567": [
  "cth. +65 9123 4567",
  "mis. +65 9123 4567",
  "例如 +65 9123 4567",
  "例：+65 9123 4567",
  "p. ex. +65 9123 4567",
  "z. B. +65 9123 4567",
  "எ.கா. +65 9123 4567"
 ],
 "All sign-in options": [
  "Semua pilihan log masuk",
  "Semua opsi masuk",
  "所有登录方式",
  "すべてのサインイン方法",
  "Toutes les options de connexion",
  "Alle Anmeldeoptionen",
  "அனைத்து உள்நுழைவு வழிகள்"
 ],
 "Sign-in options": [
  "Pilihan log masuk",
  "Opsi masuk",
  "登录方式",
  "サインイン方法",
  "Options de connexion",
  "Anmeldeoptionen",
  "உள்நுழைவு வழிகள்"
 ],
 "Taking you in…": [
  "Memasukkan anda…",
  "Memasukkan Anda…",
  "正在为您登录…",
  "サインイン中…",
  "Connexion en cours…",
  "Sie werden angemeldet…",
  "உங்களை உள்ளே அழைத்துச் செல்கிறது…"
 ],
 "Continue with Google": [
  "Teruskan dengan Google",
  "Lanjutkan dengan Google",
  "使用 Google 继续",
  "Googleで続ける",
  "Continuer avec Google",
  "Weiter mit Google",
  "Google மூலம் தொடரவும்"
 ],
 "Continue with Microsoft": [
  "Teruskan dengan Microsoft",
  "Lanjutkan dengan Microsoft",
  "使用 Microsoft 继续",
  "Microsoftで続ける",
  "Continuer avec Microsoft",
  "Weiter mit Microsoft",
  "Microsoft மூலம் தொடரவும்"
 ],
 "Continue with email": [
  "Teruskan dengan e-mel",
  "Lanjutkan dengan email",
  "使用邮箱继续",
  "メールで続ける",
  "Continuer avec l'e-mail",
  "Weiter mit E-Mail",
  "மின்னஞ்சல் மூலம் தொடரவும்"
 ],
 "Email login or sign up": [
  "Log masuk atau daftar dengan e-mel",
  "Masuk atau daftar dengan email",
  "邮箱登录或注册",
  "メールでサインイン/登録",
  "Connexion ou inscription par e-mail",
  "Anmelden oder registrieren per E-Mail",
  "மின்னஞ்சல் மூலம் உள்நுழை அல்லது பதிவு"
 ],
 "Browse & order as guest — sign-up (or guest checkout) is asked at Order Summary": [
  "Layari & pesan sebagai tetamu — pendaftaran (atau bayar sebagai tetamu) diminta di Ringkasan Pesanan",
  "Jelajahi & pesan sebagai tamu — pendaftaran (atau bayar sebagai tamu) diminta di Ringkasan Pesanan",
  "以访客身份浏览和下单 — 在订单摘要页再选择注册或访客结账",
  "ゲストとして閲覧・注文 — 登録（またはゲスト決済）は注文サマリーで確認します",
  "Parcourez et commandez en invité — l'inscription (ou le paiement invité) est demandée au résumé",
  "Als Gast stöbern & bestellen — Registrierung (oder Gast-Checkout) in der Bestellübersicht",
  "விருந்தினராக உலாவி ஆர்டர் செய்யலாம் — பதிவு (அல்லது விருந்தினர் செக்அவுட்) ஆர்டர் சுருக்கத்தில் கேட்கப்படும்"
 ],
 "Verify by SMS": [
  "Sahkan melalui SMS",
  "Verifikasi lewat SMS",
  "通过短信验证",
  "SMSで確認",
  "Vérifier par SMS",
  "Per SMS verifizieren",
  "SMS மூலம் சரிபார்"
 ],
 "We verify your number by having you send us a short text from it. No code is sent to you.": [
  "Kami mengesahkan nombor anda dengan meminta anda menghantar SMS ringkas daripadanya. Tiada kod dihantar kepada anda.",
  "Kami memverifikasi nomor Anda dengan meminta Anda mengirim SMS singkat darinya. Tidak ada kode yang dikirim ke Anda.",
  "我们会请您用该号码给我们发一条短信来验证。不会向您发送验证码。",
  "お客様の番号から短いSMSを送っていただくことで確認します。コードは送信されません。",
  "Nous vérifions votre numéro en vous demandant de nous envoyer un court SMS. Aucun code ne vous est envoyé.",
  "Wir prüfen Ihre Nummer, indem Sie uns von dort eine kurze SMS senden. Es wird kein Code an Sie gesendet.",
  "உங்கள் எண்ணிலிருந்து ஒரு சிறிய SMS அனுப்பச் சொல்லி சரிபார்க்கிறோம். உங்களுக்கு குறியீடு அனுப்பப்படாது."
 ],
 "1. Using the number": [
  "1. Menggunakan nombor",
  "1. Menggunakan nomor",
  "1. 使用号码",
  "1. この番号から",
  "1. Avec le numéro",
  "1. Mit der Nummer",
  "1. இந்த எண்ணைப் பயன்படுத்தி"
 ],
 "2. Send the message": [
  "2. Hantar mesej",
  "2. Kirim pesan",
  "2. 发送消息",
  "2. メッセージを送信",
  "2. Envoyez le message",
  "2. Nachricht senden",
  "2. செய்தியை அனுப்பு"
 ],
 "to": [
  "kepada",
  "ke",
  "发送至",
  "宛先",
  "au",
  "an",
  "க்கு"
 ],
 "This code will expire in": [
  "Kod ini tamat tempoh dalam",
  "Kode ini kedaluwarsa dalam",
  "此代码将在以下时间后过期：",
  "このコードの有効期限：",
  "Ce code expire dans",
  "Dieser Code läuft ab in",
  "இந்தக் குறியீடு காலாவதியாகும் நேரம்"
 ],
 "Send from this device": [
  "Hantar dari peranti ini",
  "Kirim dari perangkat ini",
  "从此设备发送",
  "この端末から送信",
  "Envoyer depuis cet appareil",
  "Von diesem Gerät senden",
  "இந்தச் சாதனத்திலிருந்து அனுப்பு"
 ],
 "Waiting for your text… this page signs you in the moment it arrives.": [
  "Menunggu SMS anda… halaman ini akan log masuk sebaik sahaja ia tiba.",
  "Menunggu SMS Anda… halaman ini akan memasukkan Anda begitu SMS tiba.",
  "正在等待您的短信… 收到后此页面会立即为您登录。",
  "SMSを待っています… 届き次第、自動でサインインします。",
  "En attente de votre SMS… cette page vous connecte dès son arrivée.",
  "Warte auf Ihre SMS… diese Seite meldet Sie an, sobald sie eintrifft.",
  "உங்கள் SMS க்காகக் காத்திருக்கிறது… வந்தவுடன் இந்தப் பக்கம் உங்களை உள்நுழைக்கும்."
 ],
 "That code has expired.": [
  "Kod itu telah tamat tempoh.",
  "Kode itu telah kedaluwarsa.",
  "该代码已过期。",
  "このコードは期限切れです。",
  "Ce code a expiré.",
  "Dieser Code ist abgelaufen.",
  "அந்தக் குறியீடு காலாவதியாகிவிட்டது."
 ],
 "Phone sign-in isn't set up for this shop yet. Please use Email, or continue as guest.": [
  "Log masuk telefon belum disediakan untuk kedai ini. Sila guna E-mel atau teruskan sebagai tetamu.",
  "Masuk dengan telepon belum disiapkan untuk toko ini. Gunakan Email atau lanjutkan sebagai tamu.",
  "此店暂未开通手机号登录。请使用邮箱，或以访客继续。",
  "この店舗では電話番号でのサインインはまだ利用できません。メールを使うか、ゲストとして続けてください。",
  "La connexion par téléphone n'est pas encore disponible. Utilisez l'e-mail ou continuez en invité.",
  "Die Anmeldung per Telefon ist hier noch nicht eingerichtet. Bitte E-Mail nutzen oder als Gast fortfahren.",
  "இந்தக் கடைக்கு தொலைபேசி உள்நுழைவு இன்னும் அமைக்கப்படவில்லை. மின்னஞ்சலைப் பயன்படுத்தவும் அல்லது விருந்தினராகத் தொடரவும்."
 ],
 "{label} sign-in isn't set up for this shop yet. Please use Email, or continue as guest.": [
  "Log masuk {label} belum disediakan untuk kedai ini. Sila guna E-mel atau teruskan sebagai tetamu.",
  "Masuk dengan {label} belum disiapkan untuk toko ini. Gunakan Email atau lanjutkan sebagai tamu.",
  "此店暂未开通 {label} 登录。请使用邮箱，或以访客继续。",
  "この店舗では{label}でのサインインはまだ利用できません。メールを使うか、ゲストとして続けてください。",
  "La connexion {label} n'est pas encore disponible. Utilisez l'e-mail ou continuez en invité.",
  "Die Anmeldung mit {label} ist hier noch nicht eingerichtet. Bitte E-Mail nutzen oder als Gast fortfahren.",
  "இந்தக் கடைக்கு {label} உள்நுழைவு இன்னும் அமைக்கப்படவில்லை. மின்னஞ்சலைப் பயன்படுத்தவும் அல்லது விருந்தினராகத் தொடரவும்."
 ],
 "We'll send a one-time code to your email so you can enter it back here.": [
  "Kami akan menghantar kod sekali guna ke e-mel anda untuk dimasukkan semula di sini.",
  "Kami akan mengirim kode sekali pakai ke email Anda untuk dimasukkan kembali di sini.",
  "我们会向您的邮箱发送一次性验证码，请在此输入。",
  "メールにワンタイムコードを送ります。ここに入力してください。",
  "Nous enverrons un code à usage unique à votre e-mail à saisir ici.",
  "Wir senden einen Einmalcode an Ihre E-Mail, den Sie hier eingeben.",
  "உங்கள் மின்னஞ்சலுக்கு ஒருமுறை குறியீட்டை அனுப்புவோம், அதை இங்கே உள்ளிடவும்."
 ],
 " New members get {n} points.": [
  " Ahli baharu mendapat {n} mata.",
  " Anggota baru mendapat {n} poin.",
  "新会员可获得 {n} 积分。",
  "新規会員は{n}ポイント獲得。",
  " Les nouveaux membres reçoivent {n} points.",
  " Neue Mitglieder erhalten {n} Punkte.",
  "புதிய உறுப்பினர்களுக்கு {n} புள்ளிகள்."
 ],
 "Order sent": [
  "Pesanan dihantar",
  "Pesanan terkirim",
  "订单已发送",
  "注文を送信しました",
  "Commande envoyée",
  "Bestellung gesendet",
  "ஆர்டர் அனுப்பப்பட்டது"
 ],
 "Waiting for the shop to accept your order. This page updates by itself.": [
  "Menunggu kedai menerima pesanan anda. Halaman ini dikemas kini sendiri.",
  "Menunggu toko menerima pesanan Anda. Halaman ini diperbarui otomatis.",
  "正在等待门店接单。此页面会自动更新。",
  "店舗の受付をお待ちください。このページは自動で更新されます。",
  "En attente de l'acceptation par le restaurant. Cette page se met à jour seule.",
  "Wir warten auf die Annahme durch die Filiale. Diese Seite aktualisiert sich selbst.",
  "கடை உங்கள் ஆர்டரை ஏற்கக் காத்திருக்கிறது. இந்தப் பக்கம் தானாகப் புதுப்பிக்கும்."
 ],
 "Accepted: please pay": [
  "Diterima: sila bayar",
  "Diterima: silakan bayar",
  "已接单：请付款",
  "受付済み：お支払いください",
  "Acceptée : veuillez payer",
  "Angenommen: bitte bezahlen",
  "ஏற்கப்பட்டது: பணம் செலுத்தவும்"
 ],
 "Pay {amt} at the counter and quote your number. We start your order once it is paid.": [
  "Bayar {amt} di kaunter dan sebut nombor anda. Kami mula menyediakan pesanan selepas dibayar.",
  "Bayar {amt} di konter dan sebutkan nomor Anda. Pesanan diproses setelah dibayar.",
  "请在柜台支付 {amt} 并报出您的号码。付款后我们开始制作。",
  "カウンターで{amt}をお支払いの上、番号をお伝えください。お支払い後に調理を開始します。",
  "Payez {amt} au comptoir en indiquant votre numéro. Nous préparons la commande après paiement.",
  "Zahlen Sie {amt} am Tresen und nennen Sie Ihre Nummer. Wir beginnen nach der Zahlung.",
  "கவுண்டரில் {amt} செலுத்தி உங்கள் எண்ணைச் சொல்லவும். பணம் செலுத்தியதும் தயாரிக்கத் தொடங்குவோம்."
 ],
 "In the queue": [
  "Dalam giliran",
  "Dalam antrean",
  "排队中",
  "順番待ち",
  "En file d'attente",
  "In der Warteschlange",
  "வரிசையில்"
 ],
 "Your order is paid and waiting to be made.": [
  "Pesanan anda telah dibayar dan menunggu untuk disediakan.",
  "Pesanan Anda sudah dibayar dan menunggu diproses.",
  "您的订单已付款，等待制作。",
  "お支払い済みで、調理待ちです。",
  "Votre commande est payée et en attente de préparation.",
  "Ihre Bestellung ist bezahlt und wartet auf die Zubereitung.",
  "உங்கள் ஆர்டருக்குப் பணம் செலுத்தப்பட்டது, தயாரிப்புக்காகக் காத்திருக்கிறது."
 ],
 "Being prepared": [
  "Sedang disediakan",
  "Sedang disiapkan",
  "制作中",
  "調理中",
  "En préparation",
  "Wird zubereitet",
  "தயாராகிறது"
 ],
 "Your order is being made right now.": [
  "Pesanan anda sedang disediakan sekarang.",
  "Pesanan Anda sedang disiapkan sekarang.",
  "您的订单正在制作中。",
  "ただいま調理中です。",
  "Votre commande est en cours de préparation.",
  "Ihre Bestellung wird gerade zubereitet.",
  "உங்கள் ஆர்டர் இப்போது தயாராகிறது."
 ],
 "Ready!": [
  "Sedia!",
  "Siap!",
  "已备好！",
  "できました！",
  "Prête !",
  "Fertig!",
  "தயார்!"
 ],
 "Please collect your order at the counter.": [
  "Sila ambil pesanan anda di kaunter.",
  "Silakan ambil pesanan Anda di konter.",
  "请到柜台取餐。",
  "カウンターでお受け取りください。",
  "Veuillez retirer votre commande au comptoir.",
  "Bitte holen Sie Ihre Bestellung am Tresen ab.",
  "கவுண்டரில் உங்கள் ஆர்டரை எடுத்துக்கொள்ளுங்கள்."
 ],
 "Collected": [
  "Telah diambil",
  "Sudah diambil",
  "已取餐",
  "受け取り済み",
  "Retirée",
  "Abgeholt",
  "எடுக்கப்பட்டது"
 ],
 "Enjoy! Thank you for ordering.": [
  "Selamat menjamu selera! Terima kasih kerana memesan.",
  "Selamat menikmati! Terima kasih telah memesan.",
  "请慢用！感谢您的订购。",
  "お楽しみください！ご注文ありがとうございます。",
  "Bon appétit ! Merci pour votre commande.",
  "Guten Appetit! Danke für Ihre Bestellung.",
  "சுவையுங்கள்! ஆர்டர் செய்ததற்கு நன்றி."
 ],
 "The shop could not take this order. Please ask at the counter, or order again.": [
  "Kedai tidak dapat menerima pesanan ini. Sila tanya di kaunter atau pesan semula.",
  "Toko tidak dapat menerima pesanan ini. Silakan tanya di konter atau pesan lagi.",
  "门店无法接受此订单。请到柜台询问，或重新下单。",
  "店舗がこの注文を受けられませんでした。カウンターでご相談いただくか、もう一度ご注文ください。",
  "Le restaurant n'a pas pu prendre cette commande. Demandez au comptoir ou recommandez.",
  "Die Filiale konnte die Bestellung nicht annehmen. Bitte am Tresen fragen oder erneut bestellen.",
  "கடையால் இந்த ஆர்டரை ஏற்க முடியவில்லை. கவுண்டரில் கேளுங்கள் அல்லது மீண்டும் ஆர்டர் செய்யுங்கள்."
 ],
 "Order cancelled": [
  "Pesanan dibatalkan",
  "Pesanan dibatalkan",
  "订单已取消",
  "注文はキャンセルされました",
  "Commande annulée",
  "Bestellung storniert",
  "ஆர்டர் ரத்து செய்யப்பட்டது"
 ],
 "Your number is {n}": [
  "Nombor anda ialah {n}",
  "Nomor Anda adalah {n}",
  "您的号码是 {n}",
  "番号は{n}です",
  "Votre numéro est {n}",
  "Ihre Nummer ist {n}",
  "உங்கள் எண் {n}"
 ],
 "Status updates automatically.": [
  "Status dikemas kini secara automatik.",
  "Status diperbarui otomatis.",
  "状态会自动更新。",
  "状況は自動で更新されます。",
  "Le statut se met à jour automatiquement.",
  "Der Status aktualisiert sich automatisch.",
  "நிலை தானாகப் புதுப்பிக்கப்படும்."
 ],
 "Pay now": [
  "Bayar sekarang",
  "Bayar sekarang",
  "立即付款",
  "今すぐ支払う",
  "Payer maintenant",
  "Jetzt bezahlen",
  "இப்போது செலுத்து"
 ],
 "Pay by card": [
  "Bayar dengan kad",
  "Bayar dengan kartu",
  "银行卡支付",
  "カードで支払う",
  "Payer par carte",
  "Mit Karte bezahlen",
  "அட்டையில் செலுத்து"
 ],
 "Pay with PayNow": [
  "Bayar dengan PayNow",
  "Bayar dengan PayNow",
  "使用 PayNow 支付",
  "PayNowで支払う",
  "Payer avec PayNow",
  "Mit PayNow bezahlen",
  "PayNow மூலம் செலுத்து"
 ],
 "Cancel this order?": [
  "Batalkan pesanan ini?",
  "Batalkan pesanan ini?",
  "取消此订单？",
  "この注文をキャンセルしますか？",
  "Annuler cette commande ?",
  "Diese Bestellung stornieren?",
  "இந்த ஆர்டரை ரத்து செய்யவா?"
 ],
 "Points or a coupon you used will be returned.": [
  "Mata atau kupon yang digunakan akan dipulangkan.",
  "Poin atau kupon yang dipakai akan dikembalikan.",
  "已使用的积分或优惠券将退还。",
  "使用したポイントやクーポンは返却されます。",
  "Les points ou le coupon utilisés seront restitués.",
  "Eingelöste Punkte oder Gutscheine werden zurückgegeben.",
  "பயன்படுத்திய புள்ளிகள் அல்லது கூப்பன் திருப்பித் தரப்படும்."
 ],
 "Yes, cancel my order": [
  "Ya, batalkan pesanan saya",
  "Ya, batalkan pesanan saya",
  "是，取消我的订单",
  "はい、キャンセルします",
  "Oui, annuler ma commande",
  "Ja, Bestellung stornieren",
  "ஆம், என் ஆர்டரை ரத்து செய்"
 ],
 "Keep my order": [
  "Kekalkan pesanan saya",
  "Pertahankan pesanan saya",
  "保留我的订单",
  "注文を残す",
  "Garder ma commande",
  "Bestellung behalten",
  "என் ஆர்டரை வைத்திரு"
 ],
 "View in Account": [
  "Lihat dalam Akaun",
  "Lihat di Akun",
  "在账户中查看",
  "アカウントで見る",
  "Voir dans le compte",
  "Im Konto ansehen",
  "கணக்கில் பார்"
 ],
 "Back": [
  "Kembali",
  "Kembali",
  "返回",
  "戻る",
  "Retour",
  "Zurück",
  "பின்செல்"
 ],
 "Ordering isn't available right now": [
  "Pesanan tidak tersedia sekarang",
  "Pemesanan tidak tersedia saat ini",
  "暂时无法下单",
  "現在ご注文いただけません",
  "La commande n'est pas disponible pour le moment",
  "Bestellen ist derzeit nicht möglich",
  "இப்போது ஆர்டர் செய்ய இயலாது"
 ],
 "Please order at the counter, or try again in a moment.": [
  "Sila pesan di kaunter atau cuba sebentar lagi.",
  "Silakan pesan di konter atau coba lagi sebentar lagi.",
  "请到柜台下单，或稍后再试。",
  "カウンターでご注文いただくか、しばらくしてからお試しください。",
  "Commandez au comptoir ou réessayez dans un instant.",
  "Bitte am Tresen bestellen oder gleich noch einmal versuchen.",
  "கவுண்டரில் ஆர்டர் செய்யுங்கள் அல்லது சிறிது நேரம் கழித்து முயற்சிக்கவும்."
 ],
 "No connection. Please try again.": [
  "Tiada sambungan. Sila cuba lagi.",
  "Tidak ada koneksi. Silakan coba lagi.",
  "无网络连接，请重试。",
  "接続できません。もう一度お試しください。",
  "Pas de connexion. Réessayez.",
  "Keine Verbindung. Bitte erneut versuchen.",
  "இணைப்பு இல்லை. மீண்டும் முயற்சிக்கவும்."
 ],
 "No connection. Retrying…": [
  "Tiada sambungan. Mencuba semula…",
  "Tidak ada koneksi. Mencoba lagi…",
  "无网络连接，正在重试…",
  "接続できません。再試行中…",
  "Pas de connexion. Nouvelle tentative…",
  "Keine Verbindung. Neuer Versuch…",
  "இணைப்பு இல்லை. மீண்டும் முயல்கிறது…"
 ],
 "Couldn't refresh. Retrying…": [
  "Tidak dapat menyegar. Mencuba semula…",
  "Gagal memuat ulang. Mencoba lagi…",
  "无法刷新，正在重试…",
  "更新できません。再試行中…",
  "Actualisation impossible. Nouvelle tentative…",
  "Aktualisierung fehlgeschlagen. Neuer Versuch…",
  "புதுப்பிக்க முடியவில்லை. மீண்டும் முயல்கிறது…"
 ],
 "No connection. Your order was not sent. Please try again.": [
  "Tiada sambungan. Pesanan anda tidak dihantar. Sila cuba lagi.",
  "Tidak ada koneksi. Pesanan Anda belum terkirim. Silakan coba lagi.",
  "无网络连接，订单未发送，请重试。",
  "接続できず、注文は送信されませんでした。もう一度お試しください。",
  "Pas de connexion. Votre commande n'a pas été envoyée. Réessayez.",
  "Keine Verbindung. Ihre Bestellung wurde nicht gesendet. Bitte erneut versuchen.",
  "இணைப்பு இல்லை. உங்கள் ஆர்டர் அனுப்பப்படவில்லை. மீண்டும் முயற்சிக்கவும்."
 ],
 "We couldn't place your order. Please try again, or order at the counter.": [
  "Kami tidak dapat membuat pesanan anda. Sila cuba lagi atau pesan di kaunter.",
  "Kami tidak dapat memproses pesanan Anda. Silakan coba lagi atau pesan di konter.",
  "无法提交您的订单。请重试，或到柜台下单。",
  "注文を送信できませんでした。もう一度お試しいただくか、カウンターでご注文ください。",
  "Nous n'avons pas pu passer votre commande. Réessayez ou commandez au comptoir.",
  "Ihre Bestellung konnte nicht aufgegeben werden. Bitte erneut versuchen oder am Tresen bestellen.",
  "உங்கள் ஆர்டரை வைக்க முடியவில்லை. மீண்டும் முயற்சிக்கவும் அல்லது கவுண்டரில் ஆர்டர் செய்யவும்."
 ],
 "One of your items just sold out. Please check your bag.": [
  "Salah satu item anda baru sahaja habis. Sila semak beg anda.",
  "Salah satu item Anda baru saja habis. Silakan periksa tas Anda.",
  "您的某个菜品刚售罄，请检查购物袋。",
  "商品の1つが売り切れました。バッグをご確認ください。",
  "L'un de vos articles vient d'être épuisé. Vérifiez votre panier.",
  "Ein Artikel ist gerade ausverkauft. Bitte prüfen Sie Ihre Tasche.",
  "உங்கள் உருப்படிகளில் ஒன்று தீர்ந்துவிட்டது. பையைச் சரிபார்க்கவும்."
 ],
 "Online payment isn't available right now. You can pay at the counter.": [
  "Pembayaran dalam talian tidak tersedia sekarang. Anda boleh bayar di kaunter.",
  "Pembayaran online tidak tersedia saat ini. Anda bisa bayar di konter.",
  "暂时无法在线支付，您可以在柜台付款。",
  "現在オンライン決済は利用できません。カウンターでお支払いください。",
  "Le paiement en ligne n'est pas disponible. Vous pouvez payer au comptoir.",
  "Online-Zahlung ist derzeit nicht verfügbar. Sie können am Tresen zahlen.",
  "ஆன்லைன் கட்டணம் இப்போது இல்லை. கவுண்டரில் செலுத்தலாம்."
 ],
 "Too many orders from this device. Please wait a few minutes or order at the counter.": [
  "Terlalu banyak pesanan daripada peranti ini. Sila tunggu beberapa minit atau pesan di kaunter.",
  "Terlalu banyak pesanan dari perangkat ini. Tunggu beberapa menit atau pesan di konter.",
  "此设备下单过多。请等待几分钟或到柜台下单。",
  "この端末からの注文が多すぎます。数分待つか、カウンターでご注文ください。",
  "Trop de commandes depuis cet appareil. Patientez quelques minutes ou commandez au comptoir.",
  "Zu viele Bestellungen von diesem Gerät. Bitte einige Minuten warten oder am Tresen bestellen.",
  "இந்தச் சாதனத்திலிருந்து அதிக ஆர்டர்கள். சில நிமிடங்கள் காத்திருக்கவும் அல்லது கவுண்டரில் ஆர்டர் செய்யவும்."
 ],
 "Your points balance changed. Please check your total and try again.": [
  "Baki mata anda berubah. Sila semak jumlah dan cuba lagi.",
  "Saldo poin Anda berubah. Periksa total dan coba lagi.",
  "您的积分余额已变化，请检查总额后重试。",
  "ポイント残高が変わりました。合計を確認してもう一度お試しください。",
  "Votre solde de points a changé. Vérifiez le total et réessayez.",
  "Ihr Punktestand hat sich geändert. Bitte Summe prüfen und erneut versuchen.",
  "உங்கள் புள்ளி இருப்பு மாறிவிட்டது. மொத்தத்தைச் சரிபார்த்து மீண்டும் முயற்சிக்கவும்."
 ],
 "That coupon can't be used on this order. Please check your total and try again.": [
  "Kupon itu tidak boleh digunakan untuk pesanan ini. Sila semak jumlah dan cuba lagi.",
  "Kupon itu tidak dapat dipakai untuk pesanan ini. Periksa total dan coba lagi.",
  "该优惠券不能用于此订单。请检查总额后重试。",
  "このクーポンはこの注文では使えません。合計を確認してもう一度お試しください。",
  "Ce coupon ne peut pas être utilisé ici. Vérifiez le total et réessayez.",
  "Dieser Gutschein ist für diese Bestellung nicht gültig. Bitte Summe prüfen und erneut versuchen.",
  "அந்தக் கூப்பனை இந்த ஆர்டரில் பயன்படுத்த முடியாது. மொத்தத்தைச் சரிபார்த்து மீண்டும் முயற்சிக்கவும்."
 ],
 "That code didn't work. Check it and try again, or ask for a new one.": [
  "Kod itu tidak berfungsi. Semak dan cuba lagi, atau minta kod baharu.",
  "Kode itu tidak berhasil. Periksa dan coba lagi, atau minta kode baru.",
  "该验证码无效。请检查后重试，或重新获取。",
  "コードが正しくありません。確認して再入力するか、新しいコードを請求してください。",
  "Ce code n'a pas fonctionné. Vérifiez-le ou demandez-en un nouveau.",
  "Der Code hat nicht funktioniert. Prüfen Sie ihn oder fordern Sie einen neuen an.",
  "அந்தக் குறியீடு வேலை செய்யவில்லை. சரிபார்த்து மீண்டும் முயலவும் அல்லது புதியதைக் கேட்கவும்."
 ],
 "This order can no longer be cancelled.": [
  "Pesanan ini tidak lagi boleh dibatalkan.",
  "Pesanan ini tidak dapat dibatalkan lagi.",
  "此订单已无法取消。",
  "この注文はもうキャンセルできません。",
  "Cette commande ne peut plus être annulée.",
  "Diese Bestellung kann nicht mehr storniert werden.",
  "இந்த ஆர்டரை இனி ரத்து செய்ய முடியாது."
 ],
 "We can't find that order.": [
  "Kami tidak jumpa pesanan itu.",
  "Kami tidak menemukan pesanan itu.",
  "找不到该订单。",
  "その注文が見つかりません。",
  "Nous ne trouvons pas cette commande.",
  "Diese Bestellung wurde nicht gefunden.",
  "அந்த ஆர்டரைக் காணவில்லை."
 ],
 "Beer / Whisky": [
  "Bir / Wiski",
  "Bir / Wiski",
  "啤酒 / 威士忌",
  "ビール / ウイスキー",
  "Bière / Whisky",
  "Bier / Whisky",
  "பீர் / விஸ்கி"
 ],
 "Beverages": [
  "Minuman",
  "Minuman",
  "饮料",
  "ドリンク",
  "Boissons",
  "Getränke",
  "பானங்கள்"
 ],
 "Braised Dishes": [
  "Hidangan Braise",
  "Hidangan Braise",
  "卤味",
  "煮込み料理",
  "Plats braisés",
  "Geschmorte Gerichte",
  "பிரேஸ் உணவுகள்"
 ],
 "Claypot": [
  "Periuk Tanah",
  "Hidangan Kuali Tanah",
  "煲仔饭",
  "土鍋料理",
  "Marmite en terre",
  "Tontopf",
  "மண்பானை உணவு"
 ],
 "Coffee & Tea": [
  "Kopi & Teh",
  "Kopi & Teh",
  "咖啡与茶",
  "コーヒー＆紅茶",
  "Café et thé",
  "Kaffee & Tee",
  "காபி & தேநீர்"
 ],
 "Dessert": [
  "Pencuci Mulut",
  "Hidangan Penutup",
  "甜点",
  "デザート",
  "Dessert",
  "Dessert",
  "இனிப்பு"
 ],
 "Fried Rice": [
  "Nasi Goreng",
  "Nasi Goreng",
  "炒饭",
  "チャーハン",
  "Riz sauté",
  "Gebratener Reis",
  "வறுத்த சாதம்"
 ],
 "Jasmine Rice": [
  "Nasi Wangi",
  "Nasi Melati",
  "香米饭",
  "ジャスミンライス",
  "Riz au jasmin",
  "Jasminreis",
  "மல்லிகை சாதம்"
 ],
 "Nasi Lemak": [
  "Nasi Lemak",
  "Nasi Lemak",
  "椰浆饭",
  "ナシレマ",
  "Nasi Lemak",
  "Nasi Lemak",
  "நாசி லெமாக்"
 ],
 "Noodle": [
  "Mi",
  "Mi",
  "面食",
  "麺類",
  "Nouilles",
  "Nudeln",
  "நூடுல்ஸ்"
 ],
 "Omelette Egg": [
  "Telur Dadar",
  "Telur Dadar",
  "煎蛋",
  "オムレツ",
  "Omelette",
  "Omelett",
  "ஆம்லெட்"
 ],
 "Others": [
  "Lain-lain",
  "Lainnya",
  "其他",
  "その他",
  "Autres",
  "Sonstiges",
  "மற்றவை"
 ],
 "Pet Cai Fan/ Gelato": [
  "Pet Cai Fan/ Gelato",
  "Pet Cai Fan/ Gelato",
  "杂菜饭 / 意式冰淇淋",
  "惣菜ライス / ジェラート",
  "Riz aux légumes / Gelato",
  "Gemüsereis / Gelato",
  "பெட் காய் ஃபான் / ஜெலாட்டோ"
 ],
 "Seafood Dishes": [
  "Hidangan Makanan Laut",
  "Hidangan Seafood",
  "海鲜",
  "シーフード",
  "Fruits de mer",
  "Meeresfrüchte",
  "கடல் உணவுகள்"
 ],
 "Starter & Side Dishes": [
  "Pembuka Selera & Hidangan Sampingan",
  "Hidangan Pembuka & Pendamping",
  "前菜与配菜",
  "前菜・サイドメニュー",
  "Entrées et accompagnements",
  "Vorspeisen & Beilagen",
  "starter & பக்க உணவுகள்"
 ],
 "Toast": [
  "Roti Bakar",
  "Roti Panggang",
  "吐司",
  "トースト",
  "Toasts",
  "Toast",
  "டோஸ்ட்"
 ],
 "Tofu Dishes": [
  "Hidangan Tauhu",
  "Hidangan Tahu",
  "豆腐",
  "豆腐料理",
  "Plats de tofu",
  "Tofu-Gerichte",
  "டோஃபு உணவுகள்"
 ],
 "Tornado Egg Rice": [
  "Nasi Telur Tornado",
  "Nasi Telur Tornado",
  "龙卷风蛋饭",
  "トルネードエッグライス",
  "Riz à l'œuf tornade",
  "Tornado-Ei-Reis",
  "டொர்னாடோ முட்டை சாதம்"
 ],
 "Vegetables Dishes": [
  "Hidangan Sayur",
  "Hidangan Sayur",
  "蔬菜",
  "野菜料理",
  "Plats de légumes",
  "Gemüsegerichte",
  "காய்கறி உணவுகள்"
 ],
 "Order Now · {n} item": [
  "Pesan Sekarang · {n} item",
  "Pesan Sekarang · {n} item",
  "立即下单 · {n} 件",
  "今すぐ注文 · {n}点",
  "Commander · {n} article",
  "Jetzt bestellen · {n} Artikel",
  "இப்போது ஆர்டர் · {n} உருப்படி"
 ],
 "Order Now · {n} items": [
  "Pesan Sekarang · {n} item",
  "Pesan Sekarang · {n} item",
  "立即下单 · {n} 件",
  "今すぐ注文 · {n}点",
  "Commander · {n} articles",
  "Jetzt bestellen · {n} Artikel",
  "இப்போது ஆர்டர் · {n} உருப்படிகள்"
 ],
 "View bag · {n} item": [
  "Lihat beg · {n} item",
  "Lihat tas · {n} item",
  "查看购物袋 · {n} 件",
  "バッグを見る · {n}点",
  "Voir le panier · {n} article",
  "Tasche ansehen · {n} Artikel",
  "பையைக் காண் · {n} உருப்படி"
 ],
 "View bag · {n} items": [
  "Lihat beg · {n} item",
  "Lihat tas · {n} item",
  "查看购物袋 · {n} 件",
  "バッグを見る · {n}点",
  "Voir le panier · {n} articles",
  "Tasche ansehen · {n} Artikel",
  "பையைக் காண் · {n} உருப்படிகள்"
 ],
 "{n} more to unlock {title}": [
  "{n} lagi untuk membuka {title}",
  "{n} lagi untuk membuka {title}",
  "再 {n} 个即可解锁 {title}",
  "あと{n}で{title}をゲット",
  "Encore {n} pour débloquer {title}",
  "Noch {n} bis {title}",
  "{title} பெற இன்னும் {n}"
 ],
 " · orders of {amt}+": [
  " · pesanan {amt}+",
  " · pesanan {amt}+",
  " · 满 {amt} 的订单",
  " · {amt}以上のご注文",
  " · commandes de {amt}+",
  " · Bestellungen ab {amt}",
  " · {amt}+ ஆர்டர்கள்"
 ],
 "Mode": [
  "Mod",
  "Mode",
  "模式",
  "モード",
  "Mode",
  "Modus",
  "முறை"
 ],
 "Order": [
  "Pesanan",
  "Pesanan",
  "订单",
  "注文",
  "Commande",
  "Bestellung",
  "ஆர்டர்"
 ],
 "Your rewards": [
  "Ganjaran anda",
  "Hadiah Anda",
  "您的奖励",
  "あなたの特典",
  "Vos récompenses",
  "Ihre Prämien",
  "உங்கள் வெகுமதிகள்"
 ],
 "Order Summary": [
  "Ringkasan pesanan",
  "Ringkasan pesanan",
  "订单摘要",
  "注文サマリー",
  "Résumé de la commande",
  "Bestellübersicht",
  "ஆர்டர் சுருக்கம்"
 ],
 "Checkout": [
  "Pembayaran",
  "Checkout",
  "结账",
  "チェックアウト",
  "Paiement",
  "Kasse",
  "செக்அவுட்"
 ],
 "Payment": [
  "Pembayaran",
  "Pembayaran",
  "付款",
  "支払い",
  "Paiement",
  "Zahlung",
  "கட்டணம்"
 ],
 "Search the menu": [
  "Cari dalam menu",
  "Cari di menu",
  "搜索菜单",
  "メニューを検索",
  "Rechercher dans le menu",
  "Menü durchsuchen",
  "மெனுவில் தேடவும்"
 ],
 "Review order": [
  "Semak pesanan",
  "Tinjau pesanan",
  "查看订单",
  "注文を確認",
  "Vérifier la commande",
  "Bestellung prüfen",
  "ஆர்டரை மதிப்பாய்வு செய்"
 ],
 "Apply": [
  "Guna",
  "Pakai",
  "使用",
  "使う",
  "Appliquer",
  "Anwenden",
  "பயன்படுத்து"
 ],
 "View": [
  "Lihat",
  "Lihat",
  "查看",
  "見る",
  "Voir",
  "Ansehen",
  "பார்"
 ],
 "Details": [
  "Butiran",
  "Detail",
  "详情",
  "詳細",
  "Détails",
  "Details",
  "விவரங்கள்"
 ],
 "Add More": [
  "Tambah lagi",
  "Tambah lagi",
  "继续添加",
  "追加する",
  "Ajouter",
  "Mehr hinzufügen",
  "மேலும் சேர்"
 ],
 "{n} in your wallet": [
  "{n} dalam dompet anda",
  "{n} di dompet Anda",
  "钱包中有 {n} 张",
  "ウォレットに{n}件",
  "{n} dans votre portefeuille",
  "{n} in Ihrer Wallet",
  "உங்கள் வாலட்டில் {n}"
 ],
 "{title} applied · ": [
  "{title} digunakan · ",
  "{title} dipakai · ",
  "已使用 {title} · ",
  "{title}を適用中 · ",
  "{title} appliqué · ",
  "{title} angewendet · ",
  "{title} பயன்படுத்தப்பட்டது · "
 ],
 "{amt} worth": [
  "bernilai {amt}",
  "senilai {amt}",
  "价值 {amt}",
  "{amt}相当",
  "valeur {amt}",
  "im Wert von {amt}",
  "மதிப்பு {amt}"
 ],
 "No minimum spend": [
  "Tiada perbelanjaan minimum",
  "Tanpa minimum belanja",
  "无最低消费",
  "最低利用額なし",
  "Sans minimum d'achat",
  "Kein Mindestbestellwert",
  "குறைந்தபட்ச செலவு இல்லை"
 ],
 "Min. spend {amt} on items only (before service charge, tax and deposits)": [
  "Perbelanjaan min. {amt} untuk item sahaja (sebelum caj perkhidmatan, cukai dan deposit)",
  "Belanja min. {amt} hanya untuk item (sebelum biaya layanan, pajak, dan deposit)",
  "仅菜品满 {amt}（不含服务费、税和押金）",
  "商品のみ{amt}以上（サービス料・税・デポジット除く）",
  "Minimum {amt} sur les articles seulement (hors service, taxes et consigne)",
  "Mindestbestellwert {amt} nur für Artikel (ohne Servicegebühr, Steuer und Pfand)",
  "பொருட்களுக்கு மட்டும் குறைந்தபட்சம் {amt} (சேவை கட்டணம், வரி, டெபாசிட் தவிர)"
 ],
 "Customise": [
  "Sesuaikan",
  "Sesuaikan",
  "定制",
  "カスタマイズ",
  "Personnaliser",
  "Anpassen",
  "தனிப்பயனாக்கு"
 ],
 "Add to bag": [
  "Tambah ke beg",
  "Tambah ke tas",
  "加入购物袋",
  "バッグに追加",
  "Ajouter au panier",
  "In die Tasche",
  "பையில் சேர்"
 ],
 "Total": [
  "Jumlah",
  "Total",
  "总计",
  "合計",
  "Total",
  "Gesamt",
  "மொத்தம்"
 ],
 "Sold out": [
  "Habis dijual",
  "Habis",
  "已售罄",
  "売り切れ",
  "Épuisé",
  "Ausverkauft",
  "விற்றுத் தீர்ந்தது"
 ],
 "Choose 1": [
  "Pilih 1",
  "Pilih 1",
  "选 1 项",
  "1つ選択",
  "Choisir 1",
  "1 wählen",
  "1 தேர்ந்தெடு"
 ],
 "Choose up to 1": [
  "Pilih sehingga 1",
  "Pilih maksimal 1",
  "最多选 1 项",
  "最大1つ選択",
  "Choisir jusqu'à 1",
  "Bis zu 1 wählen",
  "அதிகபட்சம் 1 தேர்ந்தெடு"
 ],
 "Choose any": [
  "Pilih mana-mana",
  "Pilih sesuai selera",
  "可任选",
  "自由に選択",
  "Choisir librement",
  "Beliebig wählen",
  "விரும்பியதைத் தேர்ந்தெடு"
 ],
 "Up to {n}": [
  "Sehingga {n}",
  "Hingga {n}",
  "最多 {n} 项",
  "最大{n}つ",
  "Jusqu'à {n}",
  "Bis zu {n}",
  "அதிகபட்சம் {n}"
 ],
 "+ {amt} each": [
  "+ {amt} setiap satu",
  "+ {amt} per buah",
  "每份 + {amt}",
  "1つにつき + {amt}",
  "+ {amt} pièce",
  "+ {amt} pro Stück",
  "ஒவ்வொன்றுக்கும் + {amt}"
 ],
 "Choose {x}": [
  "Pilih {x}",
  "Pilih {x}",
  "请选择 {x}",
  "{x}を選択",
  "Choisir {x}",
  "{x} wählen",
  "{x} ஐத் தேர்ந்தெடு"
 ],
 "credit": [
  "kredit",
  "kredit",
  "余额",
  "クレジット",
  "crédit",
  "Guthaben",
  "கிரெடிட்"
 ],
 "to pay with credit": [
  "untuk bayar dengan kredit",
  "untuk bayar dengan kredit",
  "以使用余额付款",
  "クレジットで支払う",
  "pour payer avec le crédit",
  "um mit Guthaben zu zahlen",
  "கிரெடிட்டில் செலுத்த"
 ],
 "Member credit": [
  "Kredit ahli",
  "Kredit anggota",
  "会员余额",
  "会員クレジット",
  "Crédit membre",
  "Mitgliedsguthaben",
  "உறுப்பினர் கிரெடிட்"
 ],
 "{amt} available. Paid now, and sent straight to the kitchen.": [
  "{amt} tersedia. Dibayar sekarang dan terus dihantar ke dapur.",
  "{amt} tersedia. Dibayar sekarang dan langsung dikirim ke dapur.",
  "可用 {amt}。立即支付并直接送到厨房。",
  "{amt}利用可能。今すぐ支払い、そのままキッチンへ送られます。",
  "{amt} disponible. Payé maintenant et envoyé directement en cuisine.",
  "{amt} verfügbar. Sofort bezahlt und direkt an die Küche gesendet.",
  "{amt} உள்ளது. இப்போதே செலுத்தப்பட்டு நேரடியாக சமையலறைக்குச் செல்லும்."
 ],
 "Not enough credit: {amt} available.": [
  "Kredit tidak mencukupi: {amt} tersedia.",
  "Kredit tidak cukup: tersedia {amt}.",
  "余额不足：可用 {amt}。",
  "クレジットが足りません：{amt}利用可能。",
  "Crédit insuffisant : {amt} disponible.",
  "Nicht genug Guthaben: {amt} verfügbar.",
  "போதிய கிரெடிட் இல்லை: {amt} உள்ளது."
 ],
 "Pay with credit": [
  "Bayar dengan kredit",
  "Bayar dengan kredit",
  "用余额支付",
  "クレジットで支払う",
  "Payer avec le crédit",
  "Mit Guthaben bezahlen",
  "கிரெடிட்டில் செலுத்து"
 ],
 "Sign in to pay with your member credit": [
  "Log masuk untuk bayar dengan kredit ahli anda",
  "Masuk untuk membayar dengan kredit anggota Anda",
  "登录后使用会员余额付款",
  "サインインして会員クレジットで支払う",
  "Connectez-vous pour payer avec votre crédit membre",
  "Melden Sie sich an, um mit Ihrem Mitgliedsguthaben zu zahlen",
  "உங்கள் உறுப்பினர் கிரெடிட்டில் செலுத்த உள்நுழையவும்"
 ],
 "Sign in to pay with your member credit.": [
  "Log masuk untuk bayar dengan kredit ahli anda.",
  "Masuk untuk membayar dengan kredit anggota Anda.",
  "登录后使用会员余额付款。",
  "サインインして会員クレジットで支払ってください。",
  "Connectez-vous pour payer avec votre crédit membre.",
  "Melden Sie sich an, um mit Ihrem Mitgliedsguthaben zu zahlen.",
  "உங்கள் உறுப்பினர் கிரெடிட்டில் செலுத்த உள்நுழையவும்."
 ],
 "& get {n} vouchers": [
  "& dapat baucar {n}",
  "& dapat voucher {n}",
  "& 获得 {n} 礼券",
  "& {n} クーポン獲得",
  "& recevez {n} de bons",
  "& {n} Gutscheine erhalten",
  "& {n} வவுச்சர்களைப் பெறவும்"
 ],
 "Long-press to copy": [
  "Tekan lama untuk salin",
  "Tekan lama untuk menyalin",
  "长按复制",
  "長押しでコピー",
  "Appui long pour copier",
  "Zum Kopieren lang drücken",
  "நகலெடுக்க நீண்ட நேரம் அழுத்தவும்"
 ],
 "{title} was taken off: it is for particular items, and none of them is in your order now.": [
  "{title} telah dikeluarkan: ia untuk item tertentu sahaja, dan tiada satu pun dalam pesanan anda sekarang.",
  "{title} dilepas: voucher ini hanya untuk item tertentu, dan tidak ada satu pun di pesanan Anda sekarang.",
  "{title} 已取消：它仅适用于指定商品，而您的订单中现在没有这些商品。",
  "{title}は外されました。対象商品専用のため、現在のご注文に対象商品がありません。",
  "{title} a été retiré : il est réservé à certains articles, et aucun n'est dans votre commande.",
  "{title} wurde entfernt: Er gilt nur für bestimmte Artikel, und keiner davon ist in Ihrer Bestellung.",
  "{title} நீக்கப்பட்டது: இது குறிப்பிட்ட பொருட்களுக்கு மட்டுமே, அவற்றில் எதுவும் இப்போது உங்கள் ஆர்டரில் இல்லை."
 ],
 "For particular items only": [
  "Untuk item tertentu sahaja",
  "Hanya untuk item tertentu",
  "仅适用于指定商品",
  "対象商品のみ",
  "Pour certains articles uniquement",
  "Nur für bestimmte Artikel",
  "குறிப்பிட்ட பொருட்களுக்கு மட்டும்"
 ],
 "None of its items is in your order": [
  "Tiada itemnya dalam pesanan anda",
  "Tidak ada itemnya di pesanan Anda",
  "您的订单中没有适用的商品",
  "ご注文に対象商品がありません",
  "Aucun de ses articles n'est dans votre commande",
  "Keiner der Artikel ist in Ihrer Bestellung",
  "அதற்குரிய பொருள் எதுவும் உங்கள் ஆர்டரில் இல்லை"
 ],
 " · one stamp for each qualifying item": [
  " · satu cop bagi setiap item yang layak",
  " · satu stempel untuk setiap item yang memenuhi syarat",
  " · 每件指定商品盖一个章",
  " · 対象商品1点につきスタンプ1個",
  " · un tampon par article éligible",
  " · ein Stempel pro teilnehmendem Artikel",
  " · தகுதியான ஒவ்வொரு பொருளுக்கும் ஒரு முத்திரை"
 ],
 " · stamps expire {date}": [
  " · cop luput pada {date}",
  " · stempel kedaluwarsa {date}",
  " · 印章于 {date} 过期",
  " · スタンプの有効期限 {date}",
  " · les tampons expirent le {date}",
  " · Stempel verfallen am {date}",
  " · முத்திரைகள் {date} அன்று காலாவதியாகும்"
 ],
 "Expire {date} unless you earn more": [
  "Luput pada {date} melainkan anda mengumpul lagi",
  "Kedaluwarsa {date} kecuali Anda mengumpulkan lagi",
  "若未再赚取积分，将于 {date} 过期",
  "新たに獲得しない場合、{date}に失効します",
  "Expirent le {date} si vous n'en gagnez pas d'autres",
  "Verfallen am {date}, wenn Sie keine weiteren sammeln",
  "மேலும் சம்பாதிக்காவிட்டால் {date} அன்று காலாவதியாகும்"
 ],
 /* Checkout, the table bill, codes and vouchers, pickup times and outlets (9 Dec 2026): our own draft translations, not yet read by a native speaker. */
 "100 points = S$1. Points only pay your own share, and never anyone else's.": ["100 mata = S$1. Mata hanya membayar bahagian anda sendiri, bukan bahagian orang lain.", "100 poin = S$1. Poin hanya membayar bagian Anda sendiri, bukan bagian orang lain.", "100 积分 = S$1。积分只能支付您自己的份额，不能替他人支付。", "100ポイント = S$1。ポイントはご自身の分のみに使え、他の方の分には使えません。", "100 points = 1 S$. Les points ne paient que votre part, jamais celle des autres.", "100 Punkte = 1 S$. Punkte bezahlen nur Ihren eigenen Anteil, nie den eines anderen.", "100 புள்ளிகள் = S$1. புள்ளிகள் உங்கள் பங்கை மட்டுமே செலுத்தும்; மற்றவர் பங்கை அல்ல."],
 "A choice in {g} is sold out": ["Satu pilihan dalam {g} telah habis dijual", "Satu pilihan di {g} sudah habis", "{g} 中有一个选项已售罄", "{g}の選択肢のひとつが売り切れです", "Un choix dans {g} est épuisé", "Eine Auswahl in {g} ist ausverkauft", "{g} இல் ஒரு தேர்வு விற்றுத் தீர்ந்தது"],
 "A coupon cannot come off once someone has paid.": ["Kupon tidak boleh dibuang selepas seseorang membayar.", "Kupon tidak dapat dilepas setelah ada yang membayar.", "有人付款后，优惠券无法取消。", "どなたかが支払った後は、クーポンを外せません。", "Un coupon ne peut plus être retiré une fois que quelqu'un a payé.", "Ein Coupon kann nicht mehr entfernt werden, sobald jemand bezahlt hat.", "யாராவது பணம் செலுத்திய பிறகு கூப்பனை நீக்க முடியாது."],
 "A payment of yours is already in progress.": ["Satu bayaran anda sedang diproses.", "Pembayaran Anda sedang diproses.", "您有一笔付款正在处理中。", "お客様のお支払いが処理中です。", "Un de vos paiements est déjà en cours.", "Eine Ihrer Zahlungen läuft bereits.", "உங்கள் கட்டணம் ஒன்று ஏற்கனவே நடைபெறுகிறது."],
 "A promo code cannot be used together with a coupon. The code was taken off; tap Pay again.": ["Kod promo tidak boleh digunakan bersama kupon. Kod telah dibuang; tekan Bayar sekali lagi.", "Kode promo tidak dapat dipakai bersama kupon. Kode telah dilepas; ketuk Bayar lagi.", "优惠码不能与优惠券同时使用。优惠码已取消，请再次点击付款。", "プロモコードはクーポンと併用できません。コードを外しました。もう一度「支払う」を押してください。", "Un code promo ne peut pas être utilisé avec un coupon. Le code a été retiré ; appuyez de nouveau sur Payer.", "Ein Promo-Code kann nicht zusammen mit einem Coupon verwendet werden. Der Code wurde entfernt; tippen Sie erneut auf Bezahlen.", "விளம்பரக் குறியீட்டை கூப்பனுடன் சேர்த்துப் பயன்படுத்த முடியாது. குறியீடு நீக்கப்பட்டது; மீண்டும் செலுத்து என்பதைத் தட்டவும்."],
 "About {n} minutes to prepare": ["Kira-kira {n} minit untuk disediakan", "Sekitar {n} menit untuk disiapkan", "约需 {n} 分钟准备", "準備に約{n}分かかります", "Environ {n} minutes de préparation", "Etwa {n} Minuten Zubereitung", "தயாரிக்க சுமார் {n} நிமிடங்கள்"],
 "Add these to my share": ["Tambah ini ke bahagian saya", "Tambahkan ini ke bagian saya", "把这些加到我的份额", "これらを自分の分に追加", "Ajouter à ma part", "Zu meinem Anteil hinzufügen", "இவற்றை என் பங்கில் சேர்"],
 "Add {amt} more in items to use this code. The minimum is {min} on the items, before service charge, tax and deposits.": ["Tambah {amt} lagi dalam item untuk menggunakan kod ini. Minimum ialah {min} pada item, sebelum caj perkhidmatan, cukai dan deposit.", "Tambah {amt} lagi dalam item untuk memakai kode ini. Minimumnya {min} pada item, sebelum biaya layanan, pajak, dan deposit.", "再加 {amt} 的商品即可使用此优惠码。商品最低消费为 {min}，不含服务费、税和押金。", "このコードを使うには、あと{amt}分の商品を追加してください。最低金額は商品代{min}（サービス料・税・デポジットを除く）です。", "Ajoutez encore {amt} d'articles pour utiliser ce code. Le minimum est de {min} sur les articles, hors service, taxes et consignes.", "Fügen Sie noch Artikel für {amt} hinzu, um diesen Code zu nutzen. Der Mindestwert beträgt {min} auf die Artikel, vor Servicegebühr, Steuer und Pfand.", "இந்தக் குறியீட்டைப் பயன்படுத்த மேலும் {amt} மதிப்புள்ள பொருட்களைச் சேர்க்கவும். சேவைக் கட்டணம், வரி, வைப்புத்தொகைக்கு முன் பொருட்களில் குறைந்தபட்சம் {min}."],
 "Added by staff": ["Ditambah oleh kakitangan", "Ditambahkan oleh staf", "由店员添加", "スタッフが追加", "Ajouté par le personnel", "Vom Personal hinzugefügt", "ஊழியர் சேர்த்தது"],
 "Already paid toward the bill": ["Sudah dibayar untuk bil", "Sudah dibayar untuk tagihan", "已为账单支付", "お会計に支払い済み", "Déjà payé sur l'addition", "Bereits auf die Rechnung gezahlt", "பில்லுக்கு ஏற்கனவே செலுத்தியது"],
 "Amount": ["Jumlah", "Jumlah", "金额", "金額", "Montant", "Betrag", "தொகை"],
 "Amount, e.g. 10.00": ["Jumlah, cth. 10.00", "Jumlah, mis. 10.00", "金额，例如 10.00", "金額（例：10.00）", "Montant, p. ex. 10.00", "Betrag, z. B. 10.00", "தொகை, எ.கா. 10.00"],
 "Applicable for this order": ["Boleh digunakan untuk pesanan ini", "Berlaku untuk pesanan ini", "适用于此订单", "この注文に使えます", "Valable pour cette commande", "Für diese Bestellung gültig", "இந்த ஆர்டருக்குப் பொருந்தும்"],
 "Applied by {n}. Shared between the payers.": ["Digunakan oleh {n}. Dikongsi antara pembayar.", "Dipakai oleh {n}. Dibagi di antara para pembayar.", "由 {n} 使用。在付款人之间分摊。", "{n}さんが適用。支払う方の間で分けられます。", "Appliqué par {n}. Partagé entre les payeurs.", "Von {n} angewendet. Wird unter den Zahlenden aufgeteilt.", "{n} பயன்படுத்தினார். பணம் செலுத்துவோரிடையே பகிரப்படும்."],
 "As soon as possible": ["Secepat mungkin", "Secepatnya", "尽快", "できるだけ早く", "Dès que possible", "So bald wie möglich", "முடிந்தவரை விரைவில்"],
 "Back to mine": ["Kembali ke bahagian saya", "Kembali ke milik saya", "返回我的", "自分の分に戻る", "Retour à ma part", "Zurück zu meinem", "என்னுடையதற்குத் திரும்பு"],
 "Bar tab": ["Tab bar", "Tab bar", "吧台账单", "バーの伝票", "Note de bar", "Bar-Rechnung", "பார் கணக்கு"],
 "Booked for later": ["Ditempah untuk kemudian", "Dipesan untuk nanti", "已预订稍后", "後で受け取る予約", "Réservé pour plus tard", "Für später vorbestellt", "பின்னர் பெற முன்பதிவு"],
 "By round": ["Mengikut pusingan", "Per putaran", "按轮次", "ラウンドごと", "Par tournée", "Nach Runde", "சுற்று வாரியாக"],
 "Call staff": ["Panggil kakitangan", "Panggil staf", "呼叫店员", "スタッフを呼ぶ", "Appeler le personnel", "Personal rufen", "ஊழியரை அழை"],
 "Call waiter for help": ["Panggil pelayan untuk bantuan", "Panggil pelayan untuk bantuan", "呼叫服务员帮忙", "係員を呼ぶ", "Appeler un serveur", "Bedienung um Hilfe rufen", "உதவிக்கு பணியாளரை அழை"],
 "Cancel this payment": ["Batalkan bayaran ini", "Batalkan pembayaran ini", "取消此付款", "この支払いをキャンセル", "Annuler ce paiement", "Diese Zahlung abbrechen", "இந்தக் கட்டணத்தை ரத்து செய்"],
 "Card and PayNow are not available yet.": ["Kad dan PayNow belum tersedia.", "Kartu dan PayNow belum tersedia.", "银行卡和 PayNow 暂不可用。", "カードとPayNowはまだご利用いただけません。", "La carte et PayNow ne sont pas encore disponibles.", "Karte und PayNow sind noch nicht verfügbar.", "கார்டு மற்றும் PayNow இன்னும் கிடைக்கவில்லை."],
 "Card or PayNow": ["Kad atau PayNow", "Kartu atau PayNow", "银行卡或 PayNow", "カードまたはPayNow", "Carte ou PayNow", "Karte oder PayNow", "கார்டு அல்லது PayNow"],
 "Check {g}": ["Semak {g}", "Periksa {g}", "请检查 {g}", "{g}を確認してください", "Vérifiez {g}", "{g} prüfen", "{g} ஐச் சரிபார்க்கவும்"],
 "Check-in code": ["Kod daftar masuk", "Kode check-in", "签到码", "チェックインコード", "Code d'enregistrement", "Check-in-Code", "செக்-இன் குறியீடு"],
 "Checking…": ["Menyemak…", "Memeriksa…", "检查中…", "確認中…", "Vérification…", "Wird geprüft…", "சரிபார்க்கிறது…"],
 "Checkout — Guest": ["Bayar — Tetamu", "Checkout — Tamu", "结账 — 访客", "お会計 — ゲスト", "Paiement — Invité", "Kasse — Gast", "செக்அவுட் — விருந்தினர்"],
 "Choose a size": ["Pilih saiz", "Pilih ukuran", "选择规格", "サイズを選ぶ", "Choisissez une taille", "Größe wählen", "அளவைத் தேர்ந்தெடுக்கவும்"],
 "Choose an outlet": ["Pilih cawangan", "Pilih gerai", "选择门店", "店舗を選ぶ", "Choisissez un point de vente", "Filiale wählen", "கிளையைத் தேர்ந்தெடுக்கவும்"],
 "Choose at least {n}": ["Pilih sekurang-kurangnya {n}", "Pilih minimal {n}", "至少选择 {n} 项", "{n}個以上選んでください", "Choisissez au moins {n}", "Mindestens {n} wählen", "குறைந்தது {n} தேர்ந்தெடுக்கவும்"],
 "Choose at payment": ["Pilih semasa membayar", "Pilih saat membayar", "付款时选择", "お支払い時に選ぶ", "Choisir au paiement", "Beim Bezahlen wählen", "செலுத்தும்போது தேர்ந்தெடுக்கவும்"],
 "Choose who shares it. The cost is split between them.": ["Pilih siapa yang berkongsi. Kos dibahagi antara mereka.", "Pilih siapa yang berbagi. Biayanya dibagi di antara mereka.", "选择由谁分摊，费用在他们之间平分。", "誰と分けるか選んでください。代金はその方々で分けます。", "Choisissez qui le partage. Le coût est réparti entre eux.", "Wählen Sie, wer es teilt. Die Kosten werden unter ihnen aufgeteilt.", "யார் பகிர்கிறார்கள் என்பதைத் தேர்ந்தெடுக்கவும். செலவு அவர்களிடையே பிரிக்கப்படும்."],
 "Choose {a} to {b}": ["Pilih {a} hingga {b}", "Pilih {a} sampai {b}", "选择 {a} 至 {b} 项", "{a}〜{b}個選んでください", "Choisissez de {a} à {b}", "{a} bis {b} wählen", "{a} முதல் {b} வரை தேர்ந்தெடுக்கவும்"],
 "Choose {n}": ["Pilih {n}", "Pilih {n}", "选择 {n} 项", "{n}個選んでください", "Choisissez-en {n}", "{n} wählen", "{n} தேர்ந்தெடுக்கவும்"],
 "Choose {n} more in {g}": ["Pilih {n} lagi dalam {g}", "Pilih {n} lagi di {g}", "在 {g} 中再选 {n} 项", "{g}であと{n}個選んでください", "Choisissez-en encore {n} dans {g}", "Noch {n} in {g} wählen", "{g} இல் மேலும் {n} தேர்ந்தெடுக்கவும்"],
 "Code": ["Kod", "Kode", "代码", "コード", "Code", "Code", "குறியீடு"],
 "Could not change the table. Please ask at the counter.": ["Tidak dapat menukar meja. Sila tanya di kaunter.", "Tidak dapat mengganti meja. Silakan tanya di kasir.", "无法更换桌位，请到柜台询问。", "テーブルを変更できませんでした。カウンターでお尋ねください。", "Impossible de changer de table. Veuillez demander au comptoir.", "Der Tisch konnte nicht geändert werden. Bitte fragen Sie an der Theke.", "மேசையை மாற்ற முடியவில்லை. கவுண்டரில் கேளுங்கள்."],
 "Could not check the code. Try again.": ["Tidak dapat menyemak kod. Cuba lagi.", "Tidak dapat memeriksa kode. Coba lagi.", "无法验证代码，请重试。", "コードを確認できませんでした。もう一度お試しください。", "Impossible de vérifier le code. Réessayez.", "Der Code konnte nicht geprüft werden. Bitte erneut versuchen.", "குறியீட்டைச் சரிபார்க்க முடியவில்லை. மீண்டும் முயலவும்."],
 "Could not get a PayNow QR. Please try again or pay at the counter.": ["Tidak dapat mendapatkan QR PayNow. Sila cuba lagi atau bayar di kaunter.", "Tidak dapat memperoleh QR PayNow. Silakan coba lagi atau bayar di kasir.", "无法获取 PayNow 二维码，请重试或到柜台付款。", "PayNowのQRを取得できませんでした。もう一度試すか、カウンターでお支払いください。", "Impossible d'obtenir un QR PayNow. Réessayez ou payez au comptoir.", "Es konnte kein PayNow-QR erstellt werden. Bitte erneut versuchen oder an der Theke bezahlen.", "PayNow QR ஐப் பெற முடியவில்லை. மீண்டும் முயலவும் அல்லது கவுண்டரில் செலுத்தவும்."],
 "Could not join the table. Please try again.": ["Tidak dapat menyertai meja. Sila cuba lagi.", "Tidak dapat bergabung ke meja. Silakan coba lagi.", "无法加入此桌，请重试。", "テーブルに参加できませんでした。もう一度お試しください。", "Impossible de rejoindre la table. Veuillez réessayer.", "Dem Tisch konnte nicht beigetreten werden. Bitte erneut versuchen.", "மேசையில் சேர முடியவில்லை. மீண்டும் முயலவும்."],
 "Could not work that out. Please try again.": ["Tidak dapat mengiranya. Sila cuba lagi.", "Tidak dapat menghitungnya. Silakan coba lagi.", "无法计算，请重试。", "計算できませんでした。もう一度お試しください。", "Calcul impossible. Veuillez réessayer.", "Das konnte nicht berechnet werden. Bitte erneut versuchen.", "அதைக் கணக்கிட முடியவில்லை. மீண்டும் முயலவும்."],
 "Current outlet": ["Cawangan semasa", "Gerai saat ini", "当前门店", "現在の店舗", "Point de vente actuel", "Aktuelle Filiale", "தற்போதைய கிளை"],
 "Custom amount": ["Jumlah lain", "Jumlah lain", "自定义金额", "金額を指定", "Montant libre", "Eigener Betrag", "விருப்பத் தொகை"],
 "Deposit": ["Deposit", "Deposit", "押金", "デポジット", "Consigne", "Pfand", "வைப்புத்தொகை"],
 "Dine in at {outlet} · {spot}": ["Makan di {outlet} · {spot}", "Makan di {outlet} · {spot}", "在 {outlet} 堂食 · {spot}", "{outlet}で店内飲食 · {spot}", "Sur place à {outlet} · {spot}", "Vor Ort bei {outlet} · {spot}", "{outlet} இல் உணவகத்தில் · {spot}"],
 "Directions": ["Arah", "Petunjuk arah", "路线", "道順", "Itinéraire", "Route", "வழி"],
 "Dismiss": ["Tutup", "Tutup", "关闭", "閉じる", "Fermer", "Schließen", "மூடு"],
 "Earlier order": ["Pesanan terdahulu", "Pesanan sebelumnya", "之前的订单", "以前の注文", "Commande précédente", "Frühere Bestellung", "முந்தைய ஆர்டர்"],
 "Edit amount": ["Ubah jumlah", "Ubah jumlah", "修改金额", "金額を変更", "Modifier le montant", "Betrag ändern", "தொகையைத் திருத்து"],
 "Email (optional)": ["E-mel (pilihan)", "Email (opsional)", "电子邮箱（选填）", "メール（任意）", "E-mail (facultatif)", "E-Mail (optional)", "மின்னஞ்சல் (விருப்பம்)"],
 "Enter code": ["Masukkan kod", "Masukkan kode", "输入代码", "コードを入力", "Saisir le code", "Code eingeben", "குறியீட்டை உள்ளிடவும்"],
 "Everyone at the table shares one bill. What is your name? Leave it empty to join as a guest.": ["Semua orang di meja berkongsi satu bil. Siapa nama anda? Biarkan kosong untuk menyertai sebagai tetamu.", "Semua orang di meja berbagi satu tagihan. Siapa nama Anda? Kosongkan untuk bergabung sebagai tamu.", "同桌的人共用一张账单。请问您的名字？留空则以访客身份加入。", "テーブルの全員でひとつのお会計を共有します。お名前は？空欄のままならゲストとして参加します。", "Toute la table partage une seule addition. Quel est votre nom ? Laissez vide pour rejoindre en tant qu'invité.", "Alle am Tisch teilen sich eine Rechnung. Wie heißen Sie? Leer lassen, um als Gast beizutreten.", "மேசையில் உள்ள அனைவரும் ஒரே பில்லைப் பகிர்கிறார்கள். உங்கள் பெயர் என்ன? விருந்தினராகச் சேர காலியாக விடவும்."],
 "Everyone's share": ["Bahagian semua orang", "Bagian semua orang", "每个人的份额", "全員の分", "La part de chacun", "Anteil aller", "அனைவரின் பங்கு"],
 "Take away this item": ["Bungkus item ini", "Bungkus item ini", "此项打包带走", "この品を持ち帰りにする", "Emporter cet article", "Diesen Artikel mitnehmen", "இந்தப் பொருளை எடுத்துச் செல்ல"],
 "Have it here instead": ["Makan di sini", "Makan di sini saja", "改为堂食", "店内で食べる", "Plutôt sur place", "Doch hier essen", "இங்கேயே சாப்பிட"],
 "Bring your own container": ["Bawa bekas sendiri", "Bawa wadah sendiri", "自带容器", "容器を持参", "J'apporte mon contenant", "Eigenen Behälter mitbringen", "சொந்த கொள்கலன் கொண்டு வருகிறேன்"],
 "Free": ["Percuma", "Gratis", "免费", "無料", "Gratuit", "Gratis", "இலவசம்"],
 "Fully paid ✓ — this tab is closed": ["Dibayar penuh ✓ — tab ini ditutup", "Lunas ✓ — tab ini ditutup", "已全部付清 ✓ — 此账单已关闭", "お支払い完了 ✓ — この伝票は締められました", "Entièrement payé ✓ — cette note est close", "Vollständig bezahlt ✓ — diese Rechnung ist geschlossen", "முழுமையாகச் செலுத்தப்பட்டது ✓ — இந்தக் கணக்கு மூடப்பட்டது"],
 "Generate new QR": ["Jana QR baharu", "Buat QR baru", "生成新二维码", "新しいQRを作成", "Générer un nouveau QR", "Neuen QR erstellen", "புதிய QR உருவாக்கு"],
 "Getting your QR…": ["Mendapatkan QR anda…", "Mengambil QR Anda…", "正在获取二维码…", "QRを取得中…", "Obtention de votre QR…", "Ihr QR wird abgerufen…", "உங்கள் QR பெறப்படுகிறது…"],
 "Have a voucher?": ["Ada baucar?", "Punya voucher?", "有代金券吗？", "バウチャーをお持ちですか？", "Vous avez un bon ?", "Haben Sie einen Gutschein?", "வவுச்சர் உள்ளதா?"],
 "Have a voucher? Enter the code on your receipt": ["Ada baucar? Masukkan kod pada resit anda", "Punya voucher? Masukkan kode pada struk Anda", "有代金券吗？请输入小票上的代码", "バウチャーをお持ちですか？レシートのコードを入力してください", "Vous avez un bon ? Saisissez le code de votre ticket", "Haben Sie einen Gutschein? Geben Sie den Code von Ihrem Beleg ein", "வவுச்சர் உள்ளதா? உங்கள் ரசீதில் உள்ள குறியீட்டை உள்ளிடவும்"],
 "Host": ["Hos", "Tuan rumah", "主人", "ホスト", "Hôte", "Gastgeber", "ஹோஸ்ட்"],
 "I pay {n}'s share myself": ["Saya bayar bahagian {n}", "Saya bayar bagian {n}", "我来付 {n} 的份额", "{n}さんの分を自分が払う", "Je paie la part de {n}", "Ich zahle den Anteil von {n}", "{n} இன் பங்கை நானே செலுத்துகிறேன்"],
 "Includes coupon": ["Termasuk kupon", "Termasuk kupon", "含优惠券", "クーポン適用済み", "Coupon inclus", "Inklusive Coupon", "கூப்பன் உட்பட"],
 "Item removed": ["Item dibuang", "Item dihapus", "商品已移除", "商品を削除しました", "Article retiré", "Artikel entfernt", "பொருள் நீக்கப்பட்டது"],
 "Join the table": ["Sertai meja", "Gabung ke meja", "加入此桌", "テーブルに参加", "Rejoindre la table", "Dem Tisch beitreten", "மேசையில் சேர்"],
 "Join {t}": ["Sertai {t}", "Gabung ke {t}", "加入 {t}", "{t}に参加", "Rejoindre {t}", "{t} beitreten", "{t} இல் சேர்"],
 "Joining…": ["Menyertai…", "Bergabung…", "正在加入…", "参加中…", "Connexion…", "Beitritt…", "சேர்கிறது…"],
 "Keen to sign up as a member?": ["Berminat untuk mendaftar sebagai ahli?", "Tertarik mendaftar sebagai anggota?", "想注册成为会员吗？", "会員登録しませんか？", "Envie de devenir membre ?", "Möchten Sie Mitglied werden?", "உறுப்பினராகப் பதிவு செய்ய விருப்பமா?"],
 "Leave {t} and join": ["Tinggalkan {t} dan sertai", "Tinggalkan {t} dan gabung", "离开 {t} 并加入", "{t}を離れて参加", "Quitter {t} et rejoindre", "{t} verlassen und beitreten", "{t} ஐ விட்டு இதில் சேர்"],
 "Let the host keep the reward": ["Biar hos simpan ganjaran", "Biarkan tuan rumah menyimpan hadiahnya", "让主人保留奖励", "特典はホストに渡す", "Laisser la récompense à l'hôte", "Die Prämie dem Gastgeber überlassen", "வெகுமதியை ஹோஸ்ட் வைத்துக்கொள்ளட்டும்"],
 "Location was not shared, so the outlets are listed as they are.": ["Lokasi tidak dikongsi, jadi cawangan disenaraikan seperti biasa.", "Lokasi tidak dibagikan, jadi gerai ditampilkan apa adanya.", "未共享位置，因此门店按原顺序列出。", "位置情報が共有されていないため、店舗はそのままの順で表示されます。", "La position n'a pas été partagée ; les points de vente sont listés tels quels.", "Der Standort wurde nicht geteilt, daher sind die Filialen unsortiert aufgelistet.", "இருப்பிடம் பகிரப்படவில்லை, எனவே கிளைகள் உள்ளபடியே பட்டியலிடப்பட்டுள்ளன."],
 "Locked (someone is paying)": ["Dikunci (seseorang sedang membayar)", "Terkunci (seseorang sedang membayar)", "已锁定（有人正在付款）", "ロック中（どなたかが支払い中）", "Verrouillé (quelqu'un paie)", "Gesperrt (jemand bezahlt gerade)", "பூட்டப்பட்டது (ஒருவர் செலுத்துகிறார்)"],
 "Locked until the waiter releases it": ["Dikunci sehingga pelayan membukanya", "Terkunci sampai pelayan membukanya", "已锁定，待服务员解锁", "係員が解除するまでロック中", "Verrouillé jusqu'à ce que le serveur le libère", "Gesperrt, bis die Bedienung es freigibt", "பணியாளர் விடுவிக்கும் வரை பூட்டப்பட்டது"],
 "Member price": ["Harga ahli", "Harga anggota", "会员价", "会員価格", "Prix membre", "Mitgliederpreis", "உறுப்பினர் விலை"],
 "Members get a welcome gift and can use their coupons at checkout.": ["Ahli mendapat hadiah alu-aluan dan boleh menggunakan kupon semasa membayar.", "Anggota mendapat hadiah sambutan dan dapat memakai kupon saat checkout.", "会员可获迎新礼，并可在结账时使用优惠券。", "会員はウェルカムギフトがもらえ、お会計でクーポンを使えます。", "Les membres reçoivent un cadeau de bienvenue et peuvent utiliser leurs coupons au paiement.", "Mitglieder erhalten ein Willkommensgeschenk und können ihre Coupons an der Kasse einlösen.", "உறுப்பினர்களுக்கு வரவேற்புப் பரிசு கிடைக்கும்; செக்அவுட்டில் தங்கள் கூப்பன்களைப் பயன்படுத்தலாம்."],
 "My items and my share": ["Item saya dan bahagian saya", "Item saya dan bagian saya", "我的商品和我的份额", "自分の注文と自分の分", "Mes articles et ma part", "Meine Artikel und mein Anteil", "என் பொருட்களும் என் பங்கும்"],
 "My table bill": ["Bil meja saya", "Tagihan meja saya", "我的桌位账单", "テーブルのお会計", "L'addition de ma table", "Meine Tischrechnung", "என் மேசை பில்"],
 "No pickup times on this day.": ["Tiada masa ambilan pada hari ini.", "Tidak ada waktu pengambilan pada hari ini.", "这一天没有取餐时间。", "この日は受け取り時間がありません。", "Aucun créneau de retrait ce jour-là.", "An diesem Tag gibt es keine Abholzeiten.", "இந்த நாளில் பெறும் நேரங்கள் இல்லை."],
 "No service charge": ["Tiada caj perkhidmatan", "Tanpa biaya layanan", "无服务费", "サービス料なし", "Sans frais de service", "Keine Servicegebühr", "சேவைக் கட்டணம் இல்லை"],
 "None saved": ["Tiada yang disimpan", "Tidak ada yang disimpan", "无已保存", "保存なし", "Aucun enregistré", "Nichts gespeichert", "எதுவும் சேமிக்கப்படவில்லை"],
 "Not applicable": ["Tidak berkenaan", "Tidak berlaku", "不适用", "対象外", "Non applicable", "Nicht anwendbar", "பொருந்தாது"],
 "Not available yet": ["Belum tersedia", "Belum tersedia", "暂不可用", "まだご利用いただけません", "Pas encore disponible", "Noch nicht verfügbar", "இன்னும் கிடைக்கவில்லை"],
 "Not now": ["Bukan sekarang", "Nanti saja", "暂不", "今はしない", "Pas maintenant", "Nicht jetzt", "இப்போது வேண்டாம்"],
 "Not shared": ["Tidak dikongsi", "Tidak dibagi", "未分摊", "共有なし", "Non partagé", "Nicht geteilt", "பகிரப்படவில்லை"],
 "Not taking orders right now": ["Tidak menerima pesanan buat masa ini", "Sedang tidak menerima pesanan", "目前不接受订单", "ただいま注文を受け付けていません", "Pas de commandes pour le moment", "Derzeit keine Bestellungen möglich", "தற்போது ஆர்டர்கள் ஏற்கப்படவில்லை"],
 "Open your banking app, scan this PayNow QR, and confirm the amount. This page updates on its own once your payment lands.": ["Buka aplikasi bank anda, imbas QR PayNow ini, dan sahkan jumlahnya. Halaman ini dikemas kini sendiri sebaik bayaran anda diterima.", "Buka aplikasi bank Anda, pindai QR PayNow ini, dan konfirmasi jumlahnya. Halaman ini diperbarui sendiri setelah pembayaran Anda masuk.", "打开银行应用，扫描此 PayNow 二维码并确认金额。付款到账后，本页会自动更新。", "銀行アプリを開き、このPayNow QRを読み取って金額を確認してください。入金が確認されると、このページは自動で更新されます。", "Ouvrez votre appli bancaire, scannez ce QR PayNow et confirmez le montant. Cette page se met à jour toute seule dès réception du paiement.", "Öffnen Sie Ihre Banking-App, scannen Sie diesen PayNow-QR und bestätigen Sie den Betrag. Diese Seite aktualisiert sich von selbst, sobald Ihre Zahlung eingeht.", "உங்கள் வங்கி செயலியைத் திறந்து, இந்த PayNow QR ஐ ஸ்கேன் செய்து, தொகையை உறுதிப்படுத்தவும். உங்கள் கட்டணம் வந்ததும் இந்தப் பக்கம் தானாகப் புதுப்பிக்கப்படும்."],
 "Order from here": ["Pesan dari sini", "Pesan dari sini", "从这里点餐", "ここから注文", "Commander ici", "Hier bestellen", "இங்கிருந்து ஆர்டர் செய்"],
 "Orders from this phone are kept for 24 hours. Sign up to keep them.": ["Pesanan dari telefon ini disimpan selama 24 jam. Daftar untuk menyimpannya.", "Pesanan dari ponsel ini disimpan selama 24 jam. Daftar untuk menyimpannya.", "此手机的订单保留 24 小时。注册即可长期保存。", "この端末からの注文は24時間保存されます。登録すると残しておけます。", "Les commandes de ce téléphone sont conservées 24 heures. Inscrivez-vous pour les garder.", "Bestellungen von diesem Telefon werden 24 Stunden gespeichert. Registrieren Sie sich, um sie zu behalten.", "இந்தத் தொலைபேசியின் ஆர்டர்கள் 24 மணி நேரம் வைக்கப்படும். அவற்றை வைத்திருக்கப் பதிவு செய்யவும்."],
 "Original price": ["Harga asal", "Harga asli", "原价", "通常価格", "Prix d'origine", "Originalpreis", "அசல் விலை"],
 "Our outlets": ["Cawangan kami", "Gerai kami", "我们的门店", "店舗一覧", "Nos points de vente", "Unsere Filialen", "எங்கள் கிளைகள்"],
 "Page the Waiter": ["Panggil Pelayan", "Panggil Pelayan", "呼叫服务员", "係員を呼ぶ", "Appeler le serveur", "Bedienung rufen", "பணியாளரை அழை"],
 "Page the waiter": ["Panggil pelayan", "Panggil pelayan", "呼叫服务员", "係員を呼ぶ", "Appeler le serveur", "Bedienung rufen", "பணியாளரை அழை"],
 "Paid": ["Dibayar", "Lunas", "已付", "支払い済み", "Payé", "Bezahlt", "செலுத்தப்பட்டது"],
 "Paid by": ["Dibayar oleh", "Dibayar oleh", "付款人", "支払った人", "Payé par", "Bezahlt von", "செலுத்தியவர்"],
 "Paid by {n}": ["Dibayar oleh {n}", "Dibayar oleh {n}", "由 {n} 支付", "{n}さんが支払い", "Payé par {n}", "Bezahlt von {n}", "{n} செலுத்தினார்"],
 "Pay": ["Bayar", "Bayar", "付款", "支払う", "Payer", "Bezahlen", "செலுத்து"],
 "Pay at the counter": ["Bayar di kaunter", "Bayar di kasir", "到柜台付款", "カウンターで支払う", "Payer au comptoir", "An der Theke bezahlen", "கவுண்டரில் செலுத்து"],
 "Pay mine": ["Bayar bahagian saya", "Bayar bagian saya", "付我的", "自分の分を支払う", "Payer ma part", "Meinen Anteil zahlen", "என் பங்கைச் செலுத்து"],
 "Pay one round": ["Bayar satu pusingan", "Bayar satu putaran", "付一轮", "1ラウンド分を支払う", "Payer une tournée", "Eine Runde zahlen", "ஒரு சுற்றைச் செலுத்து"],
 "Pay remaining": ["Bayar baki", "Bayar sisanya", "付剩余部分", "残りを支払う", "Payer le reste", "Rest bezahlen", "மீதியைச் செலுத்து"],
 "Pay with points": ["Bayar dengan mata", "Bayar dengan poin", "用积分支付", "ポイントで支払う", "Payer avec des points", "Mit Punkten bezahlen", "புள்ளிகளால் செலுத்து"],
 "PayNow can't be used for this amount. You can pay at the counter.": ["PayNow tidak boleh digunakan untuk jumlah ini. Anda boleh bayar di kaunter.", "PayNow tidak dapat dipakai untuk jumlah ini. Anda dapat membayar di kasir.", "此金额无法使用 PayNow。您可以到柜台付款。", "この金額ではPayNowをご利用いただけません。カウンターでお支払いいただけます。", "PayNow ne peut pas être utilisé pour ce montant. Vous pouvez payer au comptoir.", "PayNow kann für diesen Betrag nicht verwendet werden. Sie können an der Theke bezahlen.", "இந்தத் தொகைக்கு PayNow ஐப் பயன்படுத்த முடியாது. கவுண்டரில் செலுத்தலாம்."],
 "Paying…": ["Membayar…", "Membayar…", "付款中…", "支払い中…", "Paiement…", "Zahlung läuft…", "செலுத்துகிறது…"],
 "Payment received": ["Bayaran diterima", "Pembayaran diterima", "已收到付款", "お支払いを受け取りました", "Paiement reçu", "Zahlung erhalten", "கட்டணம் பெறப்பட்டது"],
 "Payment refunded": ["Bayaran dikembalikan", "Pembayaran dikembalikan", "付款已退还", "返金しました", "Paiement remboursé", "Zahlung erstattet", "கட்டணம் திருப்பியளிக்கப்பட்டது"],
 "Payments": ["Bayaran", "Pembayaran", "付款记录", "お支払い", "Paiements", "Zahlungen", "கட்டணங்கள்"],
 "Pending reward": ["Ganjaran belum selesai", "Hadiah tertunda", "待发放的奖励", "保留中の特典", "Récompense en attente", "Ausstehende Prämie", "நிலுவையில் உள்ள வெகுமதி"],
 "People splitting": ["Bilangan orang berkongsi", "Jumlah orang berbagi", "分摊人数", "分ける人数", "Personnes qui partagent", "Personen, die teilen", "பகிர்வோர் எண்ணிக்கை"],
 "Please join the table first.": ["Sila sertai meja dahulu.", "Silakan gabung ke meja dulu.", "请先加入此桌。", "先にテーブルに参加してください。", "Veuillez d'abord rejoindre la table.", "Bitte treten Sie zuerst dem Tisch bei.", "முதலில் மேசையில் சேரவும்."],
 "Please pay at the counter. Staff will confirm, and this closes on its own.": ["Sila bayar di kaunter. Kakitangan akan mengesahkan, dan ini akan ditutup sendiri.", "Silakan bayar di kasir. Staf akan mengonfirmasi, dan ini akan tertutup sendiri.", "请到柜台付款。店员确认后，此页会自动关闭。", "カウンターでお支払いください。スタッフが確認すると自動的に閉じます。", "Veuillez payer au comptoir. Le personnel confirmera et ceci se fermera tout seul.", "Bitte bezahlen Sie an der Theke. Das Personal bestätigt, und dies schließt sich von selbst.", "கவுண்டரில் செலுத்தவும். ஊழியர் உறுதிப்படுத்துவார்; இது தானாக மூடப்படும்."],
 "Points to use": ["Mata untuk digunakan", "Poin yang dipakai", "使用积分数", "使うポイント", "Points à utiliser", "Einzulösende Punkte", "பயன்படுத்த வேண்டிய புள்ளிகள்"],
 "Points, 100 or more": ["Mata, 100 atau lebih", "Poin, 100 atau lebih", "积分，100 或以上", "ポイント（100以上）", "Points, 100 ou plus", "Punkte, 100 oder mehr", "புள்ளிகள், 100 அல்லது அதற்கு மேல்"],
 "Promo code": ["Kod promo", "Kode promo", "优惠码", "プロモコード", "Code promo", "Promo-Code", "விளம்பரக் குறியீடு"],
 "Promo code or voucher": ["Kod promo atau baucar", "Kode promo atau voucher", "优惠码或代金券", "プロモコードまたはバウチャー", "Code promo ou bon", "Promo-Code oder Gutschein", "விளம்பரக் குறியீடு அல்லது வவுச்சர்"],
 "QR valid for {t}": ["QR sah selama {t}", "QR berlaku selama {t}", "二维码有效期 {t}", "QRの有効時間：{t}", "QR valable {t}", "QR gültig für {t}", "QR {t} வரை செல்லும்"],
 "Redeem maximum": ["Tebus maksimum", "Tukar maksimum", "使用最大值", "最大まで使う", "Utiliser le maximum", "Maximum einlösen", "அதிகபட்சம் பயன்படுத்து"],
 "Remaining": ["Baki", "Sisa", "剩余", "残り", "Reste", "Verbleibend", "மீதி"],
 "Request the bill": ["Minta bil", "Minta tagihan", "请求结账", "お会計をお願いする", "Demander l'addition", "Rechnung anfordern", "பில்லைக் கேள்"],
 "Review & pay": ["Semak & bayar", "Tinjau & bayar", "核对并付款", "確認して支払う", "Vérifier et payer", "Prüfen & bezahlen", "சரிபார்த்துச் செலுத்து"],
 "Rewards earned": ["Ganjaran diperoleh", "Hadiah yang diperoleh", "已获得的奖励", "獲得した特典", "Récompenses gagnées", "Erhaltene Prämien", "பெற்ற வெகுமதிகள்"],
 "Round {n}": ["Pusingan {n}", "Putaran {n}", "第 {n} 轮", "ラウンド{n}", "Tournée {n}", "Runde {n}", "சுற்று {n}"],
 "Scan the code on your receipt, or type it in.": ["Imbas kod pada resit anda, atau taipkannya.", "Pindai kode pada struk Anda, atau ketik.", "扫描小票上的代码，或手动输入。", "レシートのコードを読み取るか、入力してください。", "Scannez le code de votre ticket ou saisissez-le.", "Scannen Sie den Code auf Ihrem Beleg oder geben Sie ihn ein.", "உங்கள் ரசீதில் உள்ள குறியீட்டை ஸ்கேன் செய்யவும் அல்லது தட்டச்சு செய்யவும்."],
 "Scan the receipt or type the code": ["Imbas resit atau taip kod", "Pindai struk atau ketik kodenya", "扫描小票或输入代码", "レシートを読み取るかコードを入力", "Scannez le ticket ou saisissez le code", "Beleg scannen oder Code eingeben", "ரசீதை ஸ்கேன் செய்யவும் அல்லது குறியீட்டைத் தட்டச்சு செய்யவும்"],
 "Sending…": ["Menghantar…", "Mengirim…", "发送中…", "送信中…", "Envoi…", "Wird gesendet…", "அனுப்புகிறது…"],
 "Service": ["Perkhidmatan", "Layanan", "服务费", "サービス料", "Service", "Service", "சேவை"],
 "Share between {n}": ["Kongsi antara {n}", "Bagi di antara {n}", "由 {n} 人分摊", "{n}人で分ける", "Partager entre {n}", "Unter {n} teilen", "{n} பேரிடையே பகிர்"],
 "Share this item": ["Kongsi item ini", "Bagi item ini", "分摊此商品", "この商品を分ける", "Partager cet article", "Diesen Artikel teilen", "இந்தப் பொருளைப் பகிர்"],
 "Show the nearest first": ["Tunjuk yang terdekat dahulu", "Tampilkan yang terdekat dulu", "先显示最近的", "近い順に表示", "Afficher les plus proches d'abord", "Nächstgelegene zuerst anzeigen", "அருகிலுள்ளதை முதலில் காட்டு"],
 "Sign in to use that code.": ["Log masuk untuk menggunakan kod itu.", "Masuk untuk memakai kode itu.", "请登录后使用该代码。", "そのコードを使うにはサインインしてください。", "Connectez-vous pour utiliser ce code.", "Melden Sie sich an, um diesen Code zu nutzen.", "அந்தக் குறியீட்டைப் பயன்படுத்த உள்நுழையவும்."],
 "Sign up to use these coupons & vouchers": ["Daftar untuk menggunakan kupon & baucar ini", "Daftar untuk memakai kupon & voucher ini", "注册后即可使用这些优惠券和代金券", "登録するとこれらのクーポンとバウチャーを使えます", "Inscrivez-vous pour utiliser ces coupons et bons", "Registrieren Sie sich, um diese Coupons & Gutscheine zu nutzen", "இந்தக் கூப்பன்கள் & வவுச்சர்களைப் பயன்படுத்தப் பதிவு செய்யவும்"],
 "Size": ["Saiz", "Ukuran", "规格", "サイズ", "Taille", "Größe", "அளவு"],
 "Someone is already paying for this share.": ["Seseorang sedang membayar bahagian ini.", "Seseorang sedang membayar bagian ini.", "已有人正在支付此份额。", "この分はすでにどなたかが支払い中です。", "Quelqu'un paie déjà cette part.", "Jemand bezahlt diesen Anteil bereits.", "இந்தப் பங்கை ஒருவர் ஏற்கனவே செலுத்துகிறார்."],
 "Split & Pay": ["Bahagi & Bayar", "Bagi & Bayar", "分摊付款", "割り勘で支払う", "Partager et payer", "Teilen & Bezahlen", "பிரித்துச் செலுத்து"],
 "Split equally": ["Bahagi sama rata", "Bagi rata", "平均分摊", "均等に分ける", "Partager à parts égales", "Gleichmäßig teilen", "சமமாகப் பிரி"],
 "Staff": ["Kakitangan", "Staf", "店员", "スタッフ", "Personnel", "Personal", "ஊழியர்"],
 "Staff confirm your payment": ["Kakitangan mengesahkan bayaran anda", "Staf mengonfirmasi pembayaran Anda", "由店员确认您的付款", "スタッフがお支払いを確認します", "Le personnel confirme votre paiement", "Das Personal bestätigt Ihre Zahlung", "ஊழியர் உங்கள் கட்டணத்தை உறுதிப்படுத்துவார்"],
 "Tab total": ["Jumlah tab", "Total tab", "账单总额", "伝票の合計", "Total de la note", "Rechnungssumme", "கணக்கு மொத்தம்"],
 "Table bill": ["Bil meja", "Tagihan meja", "桌位账单", "テーブルのお会計", "Addition de la table", "Tischrechnung", "மேசை பில்"],
 "Table service": ["Layanan meja", "Layanan meja", "桌边服务", "テーブルサービス", "Service à table", "Tischservice", "மேசை சேவை"],
 "Take off {n} in {g}": ["Buang {n} dalam {g}", "Kurangi {n} di {g}", "请在 {g} 中去掉 {n} 项", "{g}から{n}個減らしてください", "Retirez-en {n} dans {g}", "{n} in {g} entfernen", "{g} இல் {n} ஐ நீக்கவும்"],
 "Tax": ["Cukai", "Pajak", "税", "税", "Taxe", "Steuer", "வரி"],
 "Thank you. Your payment has been confirmed.": ["Terima kasih. Bayaran anda telah disahkan.", "Terima kasih. Pembayaran Anda telah dikonfirmasi.", "谢谢。您的付款已确认。", "ありがとうございます。お支払いを確認しました。", "Merci. Votre paiement a été confirmé.", "Vielen Dank. Ihre Zahlung wurde bestätigt.", "நன்றி. உங்கள் கட்டணம் உறுதிப்படுத்தப்பட்டது."],
 "That code could not be used.": ["Kod itu tidak dapat digunakan.", "Kode itu tidak dapat dipakai.", "该代码无法使用。", "そのコードは使えませんでした。", "Ce code n'a pas pu être utilisé.", "Dieser Code konnte nicht verwendet werden.", "அந்தக் குறியீட்டைப் பயன்படுத்த முடியவில்லை."],
 "That code has been fully used.": ["Kod itu telah habis digunakan.", "Kode itu sudah habis dipakai.", "该代码已用完。", "そのコードは使用上限に達しました。", "Ce code a été entièrement utilisé.", "Dieser Code wurde vollständig aufgebraucht.", "அந்தக் குறியீடு முழுமையாகப் பயன்படுத்தப்பட்டுவிட்டது."],
 "That code is not active.": ["Kod itu tidak aktif.", "Kode itu tidak aktif.", "该代码未启用。", "そのコードは有効ではありません。", "Ce code n'est pas actif.", "Dieser Code ist nicht aktiv.", "அந்தக் குறியீடு செயலில் இல்லை."],
 "That code is not valid yet.": ["Kod itu belum sah.", "Kode itu belum berlaku.", "该代码尚未生效。", "そのコードはまだ使えません。", "Ce code n'est pas encore valable.", "Dieser Code ist noch nicht gültig.", "அந்தக் குறியீடு இன்னும் செல்லுபடியாகவில்லை."],
 "That code was not found.": ["Kod itu tidak ditemui.", "Kode itu tidak ditemukan.", "未找到该代码。", "そのコードは見つかりませんでした。", "Ce code est introuvable.", "Dieser Code wurde nicht gefunden.", "அந்தக் குறியீடு கிடைக்கவில்லை."],
 "That coupon cannot be used here.": ["Kupon itu tidak boleh digunakan di sini.", "Kupon itu tidak dapat dipakai di sini.", "该优惠券不能在此使用。", "そのクーポンはここでは使えません。", "Ce coupon ne peut pas être utilisé ici.", "Dieser Coupon kann hier nicht verwendet werden.", "அந்தக் கூப்பனை இங்கே பயன்படுத்த முடியாது."],
 "That item cannot be shared any more.": ["Item itu tidak boleh dikongsi lagi.", "Item itu tidak dapat dibagi lagi.", "该商品已无法再分摊。", "その商品はもう分けられません。", "Cet article ne peut plus être partagé.", "Dieser Artikel kann nicht mehr geteilt werden.", "அந்தப் பொருளை இனி பகிர முடியாது."],
 "That pickup time is no longer available. Please choose another time.": ["Masa ambilan itu tidak lagi tersedia. Sila pilih masa lain.", "Waktu pengambilan itu tidak lagi tersedia. Silakan pilih waktu lain.", "该取餐时间已不可用，请选择其他时间。", "その受け取り時間はご利用いただけなくなりました。別の時間をお選びください。", "Ce créneau de retrait n'est plus disponible. Veuillez en choisir un autre.", "Diese Abholzeit ist nicht mehr verfügbar. Bitte wählen Sie eine andere.", "அந்தப் பெறும் நேரம் இனி இல்லை. வேறு நேரத்தைத் தேர்ந்தெடுக்கவும்."],
 "That voucher can no longer be used, so it was taken off. Tap Pay again to continue without it.": ["Baucar itu tidak boleh digunakan lagi, jadi ia dibuang. Tekan Bayar sekali lagi untuk teruskan tanpanya.", "Voucher itu tidak dapat dipakai lagi, jadi dilepas. Ketuk Bayar lagi untuk lanjut tanpanya.", "该代金券已无法使用，已被取消。请再次点击付款以继续。", "そのバウチャーは使えなくなったため外しました。もう一度「支払う」を押すと、バウチャーなしで続けます。", "Ce bon ne peut plus être utilisé ; il a été retiré. Appuyez de nouveau sur Payer pour continuer sans lui.", "Dieser Gutschein kann nicht mehr verwendet werden und wurde entfernt. Tippen Sie erneut auf Bezahlen, um ohne ihn fortzufahren.", "அந்த வவுச்சரை இனி பயன்படுத்த முடியாது, எனவே அது நீக்கப்பட்டது. அது இல்லாமல் தொடர மீண்டும் செலுத்து என்பதைத் தட்டவும்."],
 "That voucher cannot be used here.": ["Baucar itu tidak boleh digunakan di sini.", "Voucher itu tidak dapat dipakai di sini.", "该代金券不能在此使用。", "そのバウチャーはここでは使えません。", "Ce bon ne peut pas être utilisé ici.", "Dieser Gutschein kann hier nicht verwendet werden.", "அந்த வவுச்சரை இங்கே பயன்படுத்த முடியாது."],
 "That voucher code was not found. Check the code on your receipt.": ["Kod baucar itu tidak ditemui. Semak kod pada resit anda.", "Kode voucher itu tidak ditemukan. Periksa kode pada struk Anda.", "未找到该代金券代码。请核对小票上的代码。", "そのバウチャーコードは見つかりませんでした。レシートのコードをご確認ください。", "Ce code de bon est introuvable. Vérifiez le code sur votre ticket.", "Dieser Gutscheincode wurde nicht gefunden. Prüfen Sie den Code auf Ihrem Beleg.", "அந்த வவுச்சர் குறியீடு கிடைக்கவில்லை. உங்கள் ரசீதில் உள்ள குறியீட்டைச் சரிபார்க்கவும்."],
 "That voucher has already been used.": ["Baucar itu telah digunakan.", "Voucher itu sudah dipakai.", "该代金券已被使用。", "そのバウチャーは使用済みです。", "Ce bon a déjà été utilisé.", "Dieser Gutschein wurde bereits verwendet.", "அந்த வவுச்சர் ஏற்கனவே பயன்படுத்தப்பட்டுவிட்டது."],
 "That voucher has expired.": ["Baucar itu telah luput.", "Voucher itu sudah kedaluwarsa.", "该代金券已过期。", "そのバウチャーは期限切れです。", "Ce bon a expiré.", "Dieser Gutschein ist abgelaufen.", "அந்த வவுச்சர் காலாவதியாகிவிட்டது."],
 "That voucher is not valid yet.": ["Baucar itu belum sah.", "Voucher itu belum berlaku.", "该代金券尚未生效。", "そのバウチャーはまだ使えません。", "Ce bon n'est pas encore valable.", "Dieser Gutschein ist noch nicht gültig.", "அந்த வவுச்சர் இன்னும் செல்லுபடியாகவில்லை."],
 "That voucher is not valid yet. It can be used from {day}.": ["Baucar itu belum sah. Ia boleh digunakan mulai {day}.", "Voucher itu belum berlaku. Dapat dipakai mulai {day}.", "该代金券尚未生效，可从 {day} 起使用。", "そのバウチャーはまだ使えません。{day}からご利用いただけます。", "Ce bon n'est pas encore valable. Il pourra être utilisé à partir du {day}.", "Dieser Gutschein ist noch nicht gültig. Er kann ab {day} verwendet werden.", "அந்த வவுச்சர் இன்னும் செல்லுபடியாகவில்லை. {day} முதல் பயன்படுத்தலாம்."],
 "That voucher was cancelled because the order that earned it was refunded.": ["Baucar itu dibatalkan kerana pesanan yang memperolehnya telah dikembalikan wang.", "Voucher itu dibatalkan karena pesanan yang menghasilkannya telah dikembalikan dananya.", "该代金券已取消，因为获得它的订单已退款。", "そのバウチャーは、獲得元の注文が返金されたため取り消されました。", "Ce bon a été annulé car la commande qui l'a généré a été remboursée.", "Dieser Gutschein wurde storniert, weil die Bestellung, mit der er verdient wurde, erstattet wurde.", "அந்த வவுச்சரைப் பெற்றுத் தந்த ஆர்டர் திருப்பியளிக்கப்பட்டதால் அது ரத்து செய்யப்பட்டது."],
 "The amount only reduces what remains.": ["Jumlah itu hanya mengurangkan baki.", "Jumlah itu hanya mengurangi sisanya.", "该金额只用于减少剩余部分。", "この金額は残額から差し引かれるだけです。", "Le montant réduit seulement ce qui reste.", "Der Betrag verringert nur den Restbetrag.", "இந்தத் தொகை மீதியை மட்டுமே குறைக்கும்."],
 "The amount pays off items, oldest round first.": ["Jumlah itu membayar item, pusingan terawal dahulu.", "Jumlah itu melunasi item, putaran terlama lebih dulu.", "该金额用于支付商品，从最早的一轮开始。", "この金額は古いラウンドの商品から順に充当されます。", "Le montant règle les articles, de la tournée la plus ancienne à la plus récente.", "Der Betrag begleicht Artikel, die älteste Runde zuerst.", "இந்தத் தொகை பொருட்களைச் செலுத்தும்; பழைய சுற்று முதலில்."],
 "The bill changed and there is nothing left to pay for this.": ["Bil telah berubah dan tiada lagi yang perlu dibayar untuk ini.", "Tagihan berubah dan tidak ada lagi yang perlu dibayar untuk ini.", "账单已变更，此项已无需付款。", "お会計が変わり、これについて支払うものはなくなりました。", "L'addition a changé et il ne reste rien à payer pour ceci.", "Die Rechnung hat sich geändert, und hierfür ist nichts mehr zu zahlen.", "பில் மாறிவிட்டது; இதற்குச் செலுத்த எதுவும் மீதமில்லை."],
 "The bill changed while you were choosing. The new amount is {amt}. Tap Pay to confirm it.": ["Bil berubah semasa anda memilih. Jumlah baharu ialah {amt}. Tekan Bayar untuk mengesahkannya.", "Tagihan berubah saat Anda memilih. Jumlah barunya {amt}. Ketuk Bayar untuk mengonfirmasi.", "在您选择期间账单有变。新金额为 {amt}。请点击付款确认。", "お選びの間にお会計が変わりました。新しい金額は{amt}です。「支払う」を押して確定してください。", "L'addition a changé pendant votre choix. Le nouveau montant est de {amt}. Appuyez sur Payer pour confirmer.", "Die Rechnung hat sich während Ihrer Auswahl geändert. Der neue Betrag ist {amt}. Tippen Sie auf Bezahlen, um zu bestätigen.", "நீங்கள் தேர்ந்தெடுக்கும்போது பில் மாறியது. புதிய தொகை {amt}. உறுதிப்படுத்த செலுத்து என்பதைத் தட்டவும்."],
 "The payment could not be started. Please try again.": ["Bayaran tidak dapat dimulakan. Sila cuba lagi.", "Pembayaran tidak dapat dimulai. Silakan coba lagi.", "无法开始付款，请重试。", "お支払いを開始できませんでした。もう一度お試しください。", "Le paiement n'a pas pu être lancé. Veuillez réessayer.", "Die Zahlung konnte nicht gestartet werden. Bitte erneut versuchen.", "கட்டணத்தைத் தொடங்க முடியவில்லை. மீண்டும் முயலவும்."],
 "The promo code could not be used, so it was taken off. Tap Pay again to continue without it.": ["Kod promo tidak dapat digunakan, jadi ia dibuang. Tekan Bayar sekali lagi untuk teruskan tanpanya.", "Kode promo tidak dapat dipakai, jadi dilepas. Ketuk Bayar lagi untuk lanjut tanpanya.", "优惠码无法使用，已被取消。请再次点击付款以继续。", "プロモコードを使えなかったため外しました。もう一度「支払う」を押すと、コードなしで続けます。", "Le code promo n'a pas pu être utilisé ; il a été retiré. Appuyez de nouveau sur Payer pour continuer sans lui.", "Der Promo-Code konnte nicht verwendet werden und wurde entfernt. Tippen Sie erneut auf Bezahlen, um ohne ihn fortzufahren.", "விளம்பரக் குறியீட்டைப் பயன்படுத்த முடியவில்லை, எனவே அது நீக்கப்பட்டது. அது இல்லாமல் தொடர மீண்டும் செலுத்து என்பதைத் தட்டவும்."],
 "The whole bill": ["Keseluruhan bil", "Seluruh tagihan", "整张账单", "お会計全体", "Toute l'addition", "Die ganze Rechnung", "முழு பில்"],
 "There is nothing left to pay for this.": ["Tiada lagi yang perlu dibayar untuk ini.", "Tidak ada lagi yang perlu dibayar untuk ini.", "此项已无需付款。", "これについて支払うものはありません。", "Il ne reste rien à payer pour ceci.", "Hierfür ist nichts mehr zu zahlen.", "இதற்குச் செலுத்த எதுவும் மீதமில்லை."],
 "This QR has expired.": ["QR ini telah luput.", "QR ini sudah kedaluwarsa.", "此二维码已过期。", "このQRは期限切れです。", "Ce QR a expiré.", "Dieser QR ist abgelaufen.", "இந்த QR காலாவதியாகிவிட்டது."],
 "This device cannot share its location.": ["Peranti ini tidak dapat berkongsi lokasinya.", "Perangkat ini tidak dapat membagikan lokasinya.", "此设备无法共享位置。", "この端末は位置情報を共有できません。", "Cet appareil ne peut pas partager sa position.", "Dieses Gerät kann seinen Standort nicht teilen.", "இந்தச் சாதனத்தால் இருப்பிடத்தைப் பகிர முடியாது."],
 "This table's bill has been paid and closed. Scan the table's code to start a new one.": ["Bil meja ini telah dibayar dan ditutup. Imbas kod meja untuk memulakan yang baharu.", "Tagihan meja ini sudah dibayar dan ditutup. Pindai kode meja untuk memulai yang baru.", "此桌的账单已付清并关闭。请扫描桌上的二维码开始新账单。", "このテーブルのお会計は支払い済みで締められました。新しく始めるにはテーブルのコードを読み取ってください。", "L'addition de cette table a été payée et close. Scannez le code de la table pour en ouvrir une nouvelle.", "Die Rechnung dieses Tisches wurde bezahlt und geschlossen. Scannen Sie den Code des Tisches, um eine neue zu beginnen.", "இந்த மேசையின் பில் செலுத்தப்பட்டு மூடப்பட்டது. புதியதைத் தொடங்க மேசையின் குறியீட்டை ஸ்கேன் செய்யவும்."],
 "To pay": ["Perlu dibayar", "Yang harus dibayar", "应付", "お支払い額", "À payer", "Zu zahlen", "செலுத்த வேண்டியது"],
 "Today": ["Hari ini", "Hari ini", "今天", "今日", "Aujourd'hui", "Heute", "இன்று"],
 "Tomorrow": ["Esok", "Besok", "明天", "明日", "Demain", "Morgen", "நாளை"],
 "Toward the bill": ["Untuk bil", "Untuk tagihan", "用于账单", "お会計に充当", "Sur l'addition", "Auf die Rechnung", "பில்லுக்காக"],
 "Type an amount": ["Taip jumlah", "Ketik jumlah", "输入金额", "金額を入力", "Saisissez un montant", "Betrag eingeben", "தொகையைத் தட்டச்சு செய்யவும்"],
 "Unclaimed": ["Belum dituntut", "Belum diklaim", "未认领", "未割り当て", "Non attribué", "Nicht zugeordnet", "உரிமை கோரப்படாதது"],
 "Undo": ["Buat asal", "Urungkan", "撤销", "元に戻す", "Annuler", "Rückgängig", "செயல்தவிர்"],
 "Unpaid": ["Belum dibayar", "Belum dibayar", "未付", "未払い", "Impayé", "Unbezahlt", "செலுத்தப்படாதது"],
 "Use my points": ["Guna mata saya", "Pakai poin saya", "使用我的积分", "ポイントを使う", "Utiliser mes points", "Meine Punkte einlösen", "என் புள்ளிகளைப் பயன்படுத்து"],
 "Verify later": ["Sahkan kemudian", "Verifikasi nanti", "稍后验证", "後で確認する", "Vérifier plus tard", "Später bestätigen", "பின்னர் சரிபார்"],
 "Verify your email to finish signing up and earn points. Until then your phone number is only used for this order.": ["Sahkan e-mel anda untuk melengkapkan pendaftaran dan mengumpul mata. Sehingga itu nombor telefon anda hanya digunakan untuk mengambil pesanan ini.", "Verifikasi email Anda untuk menyelesaikan pendaftaran dan mengumpulkan poin. Sampai saat itu nomor ponsel Anda hanya dipakai untuk mengambil pesanan ini.", "请验证电子邮箱以完成注册并赚取积分。在此之前，您的手机号仅用于领取此订单。", "メールを確認して登録を完了すると、ポイントが貯まります。それまで電話番号はこの注文の受け取りにのみ使われます。", "Vérifiez votre e-mail pour terminer l'inscription et gagner des points. D'ici là, votre numéro ne sert qu'au retrait de cette commande.", "Bestätigen Sie Ihre E-Mail, um die Registrierung abzuschließen und Punkte zu sammeln. Bis dahin wird Ihre Telefonnummer nur für die Abholung dieser Bestellung verwendet.", "பதிவை முடித்துப் புள்ளிகளைப் பெற உங்கள் மின்னஞ்சலைச் சரிபார்க்கவும். அதுவரை உங்கள் தொலைபேசி எண் இந்த ஆர்டரைப் பெறுவதற்கு மட்டுமே பயன்படும்."],
 "Voucher code": ["Kod baucar", "Kode voucher", "代金券代码", "バウチャーコード", "Code du bon", "Gutscheincode", "வவுச்சர் குறியீடு"],
 "Waiter is on the way": ["Pelayan dalam perjalanan", "Pelayan sedang menuju ke sini", "服务员正在赶来", "係員が向かっています", "Le serveur arrive", "Die Bedienung ist unterwegs", "பணியாளர் வந்துகொண்டிருக்கிறார்"],
 "Waiter paged": ["Pelayan telah dipanggil", "Pelayan telah dipanggil", "已呼叫服务员", "係員を呼びました", "Serveur appelé", "Bedienung gerufen", "பணியாளர் அழைக்கப்பட்டார்"],
 "Waiting": ["Menunggu", "Menunggu", "等待中", "待機中", "En attente", "Wartet", "காத்திருக்கிறது"],
 "Welcome voucher {amt}": ["Baucar alu-aluan {amt}", "Voucher sambutan {amt}", "迎新代金券 {amt}", "ウェルカムバウチャー {amt}", "Bon de bienvenue {amt}", "Willkommensgutschein {amt}", "வரவேற்பு வவுச்சர் {amt}"],
 "What is left, divided between us": ["Baki, dibahagi antara kita", "Sisanya, dibagi di antara kita", "剩余部分由我们平分", "残りをみんなで分ける", "Ce qui reste, divisé entre nous", "Der Rest, unter uns aufgeteilt", "மீதியை நம்மிடையே பிரித்து"],
 "When do you want it?": ["Bila anda mahukannya?", "Kapan Anda menginginkannya?", "您想什么时候取？", "いつ受け取りますか？", "Pour quand le voulez-vous ?", "Wann möchten Sie es?", "எப்போது வேண்டும்?"],
 "You are already on {t}'s tab. Joining here leaves it.": ["Anda sudah berada dalam tab {t}. Menyertai di sini bermakna meninggalkannya.", "Anda sudah berada di tab {t}. Bergabung di sini berarti meninggalkannya.", "您已在 {t} 的账单中。加入此处将离开原账单。", "すでに{t}の伝票に参加しています。ここに参加すると、そちらから外れます。", "Vous êtes déjà sur la note de {t}. Rejoindre ici vous en fait sortir.", "Sie sind bereits auf der Rechnung von {t}. Wenn Sie hier beitreten, verlassen Sie diese.", "நீங்கள் ஏற்கனவே {t} இன் கணக்கில் உள்ளீர்கள். இங்கே சேர்ந்தால் அதிலிருந்து விலகுவீர்கள்."],
 "You do not have enough points for this any more.": ["Mata anda tidak lagi mencukupi untuk ini.", "Poin Anda tidak lagi cukup untuk ini.", "您的积分已不足以支付此项。", "ポイントが足りなくなりました。", "Vous n'avez plus assez de points pour ceci.", "Sie haben dafür nicht mehr genug Punkte.", "இதற்கு உங்களிடம் இனி போதிய புள்ளிகள் இல்லை."],
 "You have already used that code.": ["Anda telah menggunakan kod itu.", "Anda sudah memakai kode itu.", "您已使用过该代码。", "そのコードはすでにお使いです。", "Vous avez déjà utilisé ce code.", "Sie haben diesen Code bereits verwendet.", "அந்தக் குறியீட்டை நீங்கள் ஏற்கனவே பயன்படுத்திவிட்டீர்கள்."],
 "Your credit is not enough for this.": ["Kredit anda tidak mencukupi untuk ini.", "Kredit Anda tidak cukup untuk ini.", "您的储值余额不足。", "クレジット残高が足りません。", "Votre crédit est insuffisant pour ceci.", "Ihr Guthaben reicht dafür nicht aus.", "இதற்கு உங்கள் கிரெடிட் போதாது."],
 "Your name": ["Nama anda", "Nama Anda", "您的名字", "お名前", "Votre nom", "Ihr Name", "உங்கள் பெயர்"],
 "Your order could not be sent. Please try again.": ["Pesanan anda tidak dapat dihantar. Sila cuba lagi.", "Pesanan Anda tidak dapat dikirim. Silakan coba lagi.", "订单未能发送，请重试。", "ご注文を送信できませんでした。もう一度お試しください。", "Votre commande n'a pas pu être envoyée. Veuillez réessayer.", "Ihre Bestellung konnte nicht gesendet werden. Bitte erneut versuchen.", "உங்கள் ஆர்டரை அனுப்ப முடியவில்லை. மீண்டும் முயலவும்."],
 "Your order is booked for {t}. We start making it shortly before.": ["Pesanan anda ditempah untuk {t}. Kami mula menyediakannya sejurus sebelum itu.", "Pesanan Anda dijadwalkan untuk {t}. Kami mulai membuatnya sesaat sebelumnya.", "您的订单已预订在 {t}。我们会在此前不久开始制作。", "ご注文は{t}に予約されました。その少し前に作り始めます。", "Votre commande est réservée pour {t}. Nous commençons à la préparer peu avant.", "Ihre Bestellung ist für {t} vorgemerkt. Wir beginnen kurz vorher mit der Zubereitung.", "உங்கள் ஆர்டர் {t} க்கு முன்பதிவு செய்யப்பட்டது. அதற்குச் சற்று முன் தயாரிக்கத் தொடங்குவோம்."],
 "Your order is moved to the table you choose.": ["Pesanan anda dipindahkan ke meja yang anda pilih.", "Pesanan Anda dipindahkan ke meja yang Anda pilih.", "您的订单将移到您选择的桌位。", "ご注文は選んだテーブルに移されます。", "Votre commande est déplacée vers la table choisie.", "Ihre Bestellung wird an den gewählten Tisch verschoben.", "உங்கள் ஆர்டர் நீங்கள் தேர்ந்தெடுக்கும் மேசைக்கு மாற்றப்படும்."],
 "Your part of the coupon": ["Bahagian kupon anda", "Bagian kupon Anda", "您分得的优惠券金额", "クーポンのあなたの分", "Votre part du coupon", "Ihr Anteil am Coupon", "கூப்பனில் உங்கள் பங்கு"],
 "Your share": ["Bahagian anda", "Bagian Anda", "您的份额", "あなたの分", "Votre part", "Ihr Anteil", "உங்கள் பங்கு"],
 "first {n} free": ["{n} pertama percuma", "{n} pertama gratis", "前 {n} 项免费", "最初の{n}個は無料", "les {n} premiers gratuits", "die ersten {n} gratis", "முதல் {n} இலவசம்"],
 "for {n}": ["untuk {n}", "untuk {n}", "给 {n}", "{n}さんの分", "pour {n}", "für {n}", "{n} க்காக"],
 "paid": ["dibayar", "lunas", "已付", "支払い済み", "payé", "bezahlt", "செலுத்தப்பட்டது"],
 "pts": ["mata", "poin", "分", "pt", "pts", "Pkt.", "புள்ளி"],
 "recorded by staff": ["direkod oleh kakitangan", "dicatat oleh staf", "由店员记录", "スタッフが記録", "enregistré par le personnel", "vom Personal erfasst", "ஊழியர் பதிவு செய்தது"],
 "reward to the host": ["ganjaran kepada hos", "hadiah untuk tuan rumah", "奖励归主人", "特典はホストへ", "récompense pour l'hôte", "Prämie an den Gastgeber", "வெகுமதி ஹோஸ்டுக்கு"],
 "shared": ["dikongsi", "dibagi", "分摊", "共有", "partagé", "geteilt", "பகிரப்பட்டது"],
 "unpaid": ["belum dibayar", "belum dibayar", "未付", "未払い", "impayé", "unbezahlt", "செலுத்தப்படாதது"],
 "you": ["anda", "Anda", "您", "あなた", "vous", "Sie", "நீங்கள்"],
 "{amt} included": ["{amt} termasuk", "termasuk {amt}", "已含 {amt}", "{amt}込み", "{amt} inclus", "{amt} inklusive", "{amt} உட்பட"],
 "{n} included": ["{n} termasuk", "termasuk {n}", "已含 {n} 项", "{n}個込み", "{n} inclus", "{n} inklusive", "{n} உட்பட"],
 "{n}'s share": ["Bahagian {n}", "Bagian {n}", "{n} 的份额", "{n}さんの分", "Part de {n}", "Anteil von {n}", "{n} இன் பங்கு"],
 "{pct}% service charge applies": ["Caj perkhidmatan {pct}% dikenakan", "Dikenakan biaya layanan {pct}%", "加收 {pct}% 服务费", "{pct}%のサービス料がかかります", "Frais de service de {pct} % en sus", "Es fällt eine Servicegebühr von {pct} % an", "{pct}% சேவைக் கட்டணம் பொருந்தும்"],
 "{title} was taken off: your items are now under its minimum spend of {amt}.": ["{title} telah dibuang: item anda kini di bawah perbelanjaan minimum {amt}.", "{title} dilepas: item Anda kini di bawah belanja minimum {amt}.", "{title} 已取消：您的商品现已低于其最低消费 {amt}。", "{title}を外しました：商品の合計が最低利用額{amt}を下回っています。", "{title} a été retiré : vos articles sont maintenant sous son minimum d'achat de {amt}.", "{title} wurde entfernt: Ihre Artikel liegen jetzt unter dem Mindestumsatz von {amt}.", "{title} நீக்கப்பட்டது: உங்கள் பொருட்கள் இப்போது அதன் குறைந்தபட்சச் செலவான {amt} க்குக் கீழே உள்ளன."],
};

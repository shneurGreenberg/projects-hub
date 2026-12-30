# מרכז פרויקטים (Shneur's Projects Hub)

אתר ציבורי בעברית (RTL) המציג את כל הפרויקטים של שניאור מתוך כספת Obsidian כמקור אמת יחיד, עם ייצוא מסונן ופרסום אוטומטי ל־GitHub Pages.

- **כתובת האתר:** `https://shneurgreenberg.github.io/projects-hub/`
- **מקור האמת:** כספת Obsidian (`02 - פרויקטים/`), מסונכרנת ב־Syncthing (לא Git).
- **אבטחה ופרטיות:** פרויקטים מוסתרים (`visibility: hidden` / `private`) לעולם לא עוזבים את המחשב המקומי. שדות ב־`hidden_fields` מוסרים בזמן הייצוא, ומסנן פרטיות מסיר סיסמאות, טוקנים, מספרי זהות, טלפונים, כתובות פרטיות, הגדרות VPN ומידע רגיש לפני כל commit.

> **אזהרת היסטוריית Git:** תוכן שפורסם בעבר ל־`published/` ונדחף ל־GitHub נשאר בהיסטוריית ה־Git של המאגר גם אם הפרויקט מוסתר מאוחר יותר. לפני ה־push הראשון של נתונים, הריצו תמיד `npm run export:dry-run` ובדקו את הפלט.

---

## פקודות עיקריות

```bash
# התקנת תלויות
npm install
npm --prefix site install

# 1. Backfill (הצעה בלבד — לא משנה פתקים בכספת)
npm run backfill
# לאחר סקירה ואישור של backfill-proposal.yaml:
npm run backfill:apply

# 2. מיזוג עדכוני בוטים (inbox/) ועדכוני אדמין (admin-updates/) לתוך הכספת
npm run merge

# 3. בדיקת ייצוא ללא כתיבה וללא push
npm run export:dry-run

# 4. ייצוא מקומי בלבד (לתצוגה מקדימה)
npm run export
npm run site:build
npm run site:preview

# 5. ייצוא ודחיפה ל-GitHub (מפעיל GitHub Actions ופריסה ל-GitHub Pages)
npm run export:push

# 6. סנכרון מלא (מיזוג + ייצוא + דחיפה)
npm run sync

# 7. אימות נתונים מפורסמים + בדיקות אוטומטיות
npm run validate:published
npm test
```

---

## הגדרת נתיב הכספת המקומית

צרו קובץ `hub.local.json` (מתעלם ב־`.gitignore`) או הגדירו משתנה סביבה `VAULT_PATH`:

```json
{
  "vaultPath": "D:\\Obsidian Vault"
}
```

בלינוקס (מחשב נייד — fallback):
```json
{
  "vaultPath": "/home/shneur-linux/Documents/Obsidian Vault"
}
```

> **חשוב:** הריצו מיזוג וייצוא ממחשב אחד בלבד (מחשב המשרד כברירת מחדל) כדי למנוע התנגשויות Syncthing.

---

## שרת HTTP קטן לבוטים (אופציונלי)

השרת מקבל `POST /api/updates` עם כותרת `Authorization: Bearer <token>`, מאמת את המבנה וכותב קובץ ל־`inbox/` בלבד (לעולם לא כותב ישירות לכספת):

```bash
export INBOX_AUTH_TOKEN="your-long-random-secret-token"
export INBOX_HOST="127.0.0.1"
export INBOX_PORT="8787"
npm run inbox:server
```

שמרו את הטוקן במנהל הסיסמאות ובמשתנה סביבה — לעולם לא בכספת או ב־Git.

---

## ממשק אדמין בווב (Sveltia CMS — אופציונלי)

זמין ב־`/projects-hub/admin/`.
- מוגבל בהרשאות GitHub לבעל המאגר (`shneurgreenberg`) בלבד.
- כותב קבצי עדכון לתיקייה `admin-updates/` בלבד (ללא מידע רגיש או פרויקטים מוסתרים במאגר).
- מחשב המשרד מושך את הקבצים (`git pull`) ומחיל אותם על הכספת בהרצת `npm run merge`.

---

## אוטומציה במחשב המשרד (Windows Task Scheduler)

הגדירו משימה מתוזמנת כל 30 דקות (ללא שליחת הודעות):

```powershell
Set-Location D:\projects-hub
git pull --rebase origin main
npm run sync
```

---

## הנחיה קצרה לבוטים (להדבקה לכל בוט)

> **דיווח למרכז הפרויקטים:** כשאתה מתחיל פרויקט, מסיים שלב, משנה סטטוס או מסיים פרויקט, צור קובץ עדכון אחד בתיקייה `inbox/` של מרכז הפרויקטים, בשם `<זמן UTC>-<project_id>-<שם הבוט>.yaml`.
> בקובץ: `project_id` (המזהה הקבוע של הפרויקט), `title` (אם זה פרויקט חדש), `reported_by` (השם שלך), `reported_at`, ואם צריך `set` (`description`, `link`, סטטוס, קטגוריה, בוט אחראי, תקציר), `add`/`remove` (משתתפים, צעדים הבאים, קישורים), ו־`log` (שורה אחת בעברית על מה נעשה).
> לכל פרויקט חובה שיהיו `description`, תיאור של מה הפרויקט ומה הוא עושה, ו־`link`, קישור לפרויקט עצמו (אתר, אפליקציה, מאגר קוד או מסמך). בפרויקט חדש שלח את שניהם, ואל תמציא קישור.
> האתר ציבורי. רק שניאור מחליט אילו פרויקטים או שדות להסתיר. אל תקבע ואל תשנה `visibility` או `hidden_fields`, ואל תפרסם ישירות לאתר או למאגר הפרסום.
> סטטוסים מותרים: רעיון, פעיל, ממתין, מושהה, הושלם, ארכיון. קטגוריות מותרות: קהילה וזיכרון, אירועים וחגים, תוכן ומדיה, גיוס וכספים, עסקים, משפחה ושורשים, מערכות ובוטים, אישי, אחר.
> אל תכתוב ישירות לכספת של Obsidian, אל תמחק קבצים, ואל תכניס סיסמאות, טוקנים, מפתחות, מספרי זהות, מספרי טלפון, כתובות פרטיות או כתובות שרת רגישות. אם אינך בטוח מה המזהה של הפרויקט, חפש אותו קודם ב־`02 - פרויקטים`.

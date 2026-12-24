# Admin panel guide — website, logins, Zoom classes, WhatsApp and online payments

For studio staff. The original modules (Students, Courses, Invoices, Renewals, Leads, Inventory,
Employees, Consent) work as before; this guide covers what is new.

**Who can do what**

| Area | Super Admin | Admin | Manager | Front desk | Accountant | Trainer |
|---|:-:|:-:|:-:|:-:|:-:|:-:|
| Website Logins — view | ✓ | ✓ | ✓ | ✓ | | |
| Website Logins — link, suspend, reset password | ✓ | ✓ | ✓ | | | |
| Classes — view | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Classes — add, edit, put on website, close | ✓ | ✓ | ✓ | | | |
| Website content, Team, Testimonials, FAQs, Announcements, Gallery, Blog | ✓ | ✓ | ✓ | | | |
| Zoom Classes — view, see which students get a link | ✓ | ✓ | ✓ | ✓ | | ✓ |
| Zoom Classes — add, edit, switch off, delete | ✓ | ✓ | ✓ | | | |
| Bookings — view | ✓ | ✓ | ✓ | ✓ | | ✓ |
| Bookings — decide a held booking (none are held today) | ✓ | ✓ | ✓ | | | |
| WhatsApp module | ✓ | ✓ | ✓ | | | |
| Online Payments — view | ✓ | ✓ | ✓ | | ✓ | |
| Refunds | ✓ | ✓ | | | ✓ | |
| Audit log & jobs | ✓ | ✓ | | | | |

Every sensitive action (publishing, linking, refunds, consent changes, suspensions, password resets)
is recorded in **Audit Log & Jobs** with who and when.

---

## Website Logins

Everyone who creates an account or signs in on the website appears here automatically — staff do not create website logins. Students sign up and sign in with their **mobile number or email** (plus password) or with **Google**; every account has a mobile number, whichever way they sign up. The *Signed up with* column shows Mobile, Email or Google, and you can filter by it.

- **Stats**: total accounts, accounts waiting to be linked, new this week, sign-ins this week.
- **Recent sign-in activity** tab: every sign-in, sign-up and failed attempt, with device and time.
- Click a row for the details: sign-in history, devices signed in, online payments, WhatsApp consent history.

**Linking an account to a student (important).** Mobile numbers typed on the website are not
verified, so a website account is never attached to a studio student automatically. When a student
signs up:
1. Open their row. If a studio student has the **same mobile**, you see *Same mobile as …* → check it is the same person (call or ask at the desk) → **Link to this student**.
2. Otherwise search by name/mobile/student ID and **Link**.
3. Once linked, the student sees their classes, invoices, receipts and can pay online in *My account*.

Other actions: **Unlink**, **Reset password** (gives a temporary password shown once — share it
privately; they must change it at next sign-in), **Sign out everywhere**, **Suspend / Reactivate**.

Students who forget their password: use **Reset password** here.

## Website → Page Content

Every text block of the website, grouped by page (home hero, ways to practise, steps, closing
call-to-action, About, Classes, Teacher training, Contact, Team/Stories/Gallery page headings,
contact details & footer, and the three policy pages).

1. Pick a section on the left. The form starts from what the website shows today.
2. Edit → **Save draft** (not live) → **Preview** opens the real website showing your draft (yellow "Preview" bar; *Exit preview* to leave).
3. **Publish** → live within seconds. The message after publishing says whether the website really updated:
   - *"Published — website updated"*: refresh the website once and the change is there.
   - *"…the website shows it within 5 minutes"* or *"…the website could not be refreshed"*: the change is saved and will appear on its own within 5 minutes. Ask an admin to run **Audit Log & Jobs → Test website connection**, which explains what to fix.

   This applies to every website page in the admin panel (Team, Blog, FAQs, Gallery and so on), not just Page Content.
4. **Discard draft** goes back to the live version.

Lists (cards, steps, values, opening hours) have **+ Add**, **↑ ↓** to reorder and **Remove**. Empty
lists hide that part of the page. Links accept a page path (`/contact`) or a full `https://` link.

**Contact details & footer** holds phone, WhatsApp number (shows the floating WhatsApp button),
email, address, Google Maps link, opening hours and social links.

**Policy pages** (privacy, terms, cancellation & refund) come with suggested drafts. They appear on
the website and in the footer only after you publish them. Review them carefully first.

## Classes

Everything about a class in one place: its prices, class times and seats, and whether it is on the website. (This replaces the old *Courses* and *Website → Programmes* pages.)

**Add a class** (*+ Add a class*), four short steps:
1. **About the class** — name; *Regular class* (Classes page) or *Teacher training course* (Teacher Training page); Yoga, Pilates or Dance; where: *In the studio*, *Online* or *Both* (students choose when booking).
2. **Prices** — how long (1 month, 3 months, 200 hours…) and the fee. Add as many as you like. *How do students pay?* — the full amount, or a deposit (the rest is invoiced, due a week before the start).
3. **Class times** (or **Groups** for teacher training) — tap the days, set the start and end time and the seats. For teacher training, the date everyone in the group starts. The name students see is made for you, e.g. "Mon, Wed, Fri · 7–8 am".
4. **On the website** — a short description, who it's for, a photo, and an optional youngest age. A preview shows how the card will look.

Finish with **Put on website** (students can book straight away) or **Save as draft**. If something is missing, the page says exactly what.

**One status per class**
| Status | What it means |
|---|---|
| **Draft** | Only staff can see it. |
| **On website** | Shown on the website; students can book. |
| **Enquiries only** | Shown on the website; students send an enquiry instead of booking. |
| **Closed** | Hidden everywhere; students already in it keep their records. *Reopen as draft* to bring it back. |

**On the list** you see each class's prices, its class times with *8 of 12 booked* (or *Full*), and what's missing for drafts.
- **Edit** — the same four sections as tabs; each saves on its own. Removing a price or class time that students already paid for keeps their records and only stops new bookings.
- **Add next group** (teacher training) — a new intake with its own start date.
- **Students** — who is in the class right now, grouped by class time, with anyone who told us about a health condition at the top. Each note shows the condition, what the student wrote, and their doctor answer. Instructors read these before class and adapt the practice, then tap **Mark as read** (optionally noting how they'll adapt, e.g. "offer a chair, no deep lunges"). *New* marks someone who joined in the last two weeks; *Starts …* someone who hasn't started yet. Shown to managers, front desk and trainers (not accountants). Managers also see **Send a WhatsApp reminder** here (the whole class, or *Remind this group* for one class time).
- **Copy** — makes a draft copy with the same prices and times to change.
- **▲ ▼** — the order classes appear on the website.
- **See on website** — opens the website.

Online classes: add the Zoom link under *Zoom Classes* (choose the class and, if you like, the class time).

## Website → Team

Public profiles for the Team page (separate from HR records — no private data is published).
**+ Add team member** → photo (upload or pick from the library), name, title, short description,
optional biography, specialisation, experience, qualifications, social links → *Visibility*:
Draft / Published / Archived. Use ↑ ↓ to set the order. **Preview team page** shows drafts.
Archive to hide; delete (from *Show archived*) to remove permanently.

## Website → Testimonials

Written and video feedback from students.
- **Video**: a **YouTube or Vimeo link** (recommended — unlisted videos are fine, fast for visitors) or an uploaded MP4/WebM up to 50 MB. Add a thumbnail, or YouTube's is used.
- **Consent (required)**: tick only what the student agreed to — show their *name*, *photo*, *video* — and note how they agreed (e.g. "signed release form, 14 Oct"). A testimonial cannot be published without consent for what it shows, and the website only ever displays consented items.
- **Feature on the home page**: featured testimonials appear on the home page; all published ones on the *Student Stories* page.
- Videos never autoplay; nothing loads from YouTube until a visitor presses play.

## Website → FAQs and Announcements

- **FAQs**: per page (Home, Classes, Teacher training, Contact). Reorder with ↑ ↓; drafts are hidden.
- **Announcements**: a banner at the top of every page. Optional link, start and end time (e.g. show a holiday notice only for that week).

## Website → Gallery & Media

- **Gallery page** tab: **Upload photos/videos** (several at once) → they are added published. Edit a caption, the screen-reader description and an album. The Gallery page and its menu link appear once something is published.
- **Media library** tab: every uploaded file with size and date. *Copy link*, or *Delete* (files still used on the website cannot be deleted).
- Limits: images 8 MB (JPG, PNG, WebP, GIF, AVIF), videos 50 MB (MP4, WebM, MOV). Files are checked by their content, not their name. SVG is not accepted (it can contain scripts).

## Website → Blog

Articles for the website's **Blog** page, newest first. "Blog" appears in the website menu once an
article is published.
**+ Write an article** → title, summary (shown on the blog page and in search results), the article,
optional cover image (a landscape photo at least 1200 px wide, plus a description for visually
impaired visitors), author and tags → *Visibility*: Draft (hidden) / Published / Archived.
- **Formatting**: leave a blank line between paragraphs. Use the toolbar for a section heading or a bulleted/numbered list (or type `## ` or `- ` at the start of a line).
- **Videos**: put the cursor where the video should go → **+ Video**. Choose either:
  - **YouTube or Vimeo link** (recommended). Paste the link; unlisted YouTube videos work too. YouTube plays smoothly on slow phones and costs nothing to stream.
  - **Upload a video file**: MP4, WebM or MOV, up to 50 MB, or one already in the library. Keep these for short clips, since uploaded videos use up the website's storage and don't adjust to slow connections.

  Add an optional caption, then **Add to article**. The video goes in after the line the cursor is on, as a line like `![caption](link)`. Move or delete that line to move or remove the video. On the website it shows as a play button and nothing loads until a visitor presses it. Starting one video stops any other video on the page.
- **Article date**: leave it empty to use the day it is first published. A future date **schedules** the article — it shows as *Scheduled* here and appears on the website on that date. A past date (e.g. for an older post you are moving over) places it by that date, below newer articles. Unpublishing and republishing keeps the date, so the article does not jump to the top.
- **Feature this article** keeps it at the top of the blog.
- **Web address & search engines** (optional): the address is made from the title (e.g. `/blog/5-gentle-stretches`) and stays the same if you rename the article, so shared links keep working. *Search title* and *Search description* change what Google shows.
- **Preview blog page** / **Preview** show drafts and scheduled articles as the website will show them.
- Under each article the website suggests up to three others, preferring ones with the same tags.

## Website → AI chatbot

*Website → Page Content → AI chatbot* controls the "Ask us" chat on the website: switch it on/off, its name,
greeting, suggested questions, extra facts (timings, fees, offers…) and extra instructions. It already reads your
programmes, plans, FAQs, team and contact details. When a visitor agrees to share their name and mobile number it
creates a lead in **Leads** (form: *website-chatbot*, with the visitor's messages for context).
First-time setup (Anthropic API key on Render): *docs/SETUP_CHATBOT.md*.

## Zoom Classes

Online class links for each course. Nothing here is public: a student sees the links only on their
website account (*My account → My Zoom classes*), with a **Join on Zoom** button.
**+ Add Zoom class** → course, batch (one class timing, or everyone in the course), class name, the
Zoom invite link, meeting ID and passcode (optional), and the schedule:
- **Repeats every week**: the days and start time (India time).
- **One-off session** (workshop, special class): a date and start time. It disappears from students' accounts once it is over.
- Length in minutes and an optional note for students (e.g. "Join 5 minutes early, keep a mat and a block ready").

**Who sees a class**: students whose enrolment in that course (and batch, if one is set) is active, due
for renewal or starting soon, **and** whose website login is linked to their student record (*Website
Logins*). Enrolments waiting for payment, ended or cancelled do not see it. Click **N students** on a
class to see exactly who gets the link, and who is enrolled but has no linked website login yet.

Switch **Show to enrolled students** off to pause a class without losing it; delete it to remove the
link for good.

## WhatsApp

See *docs/SETUP_WHATSAPP.md* to connect it first.

- **Overview**: setup checklist and counts, and **Booking messages**: one button sends four ready-made messages to Meta for approval — *booking confirmed* (class, time, start date and where), *class starts tomorrow*, *payment received* and *balance due soon*. Meta usually approves them within a day; press the button again (*Check approval and switch on*) and they start going out automatically. Only students who ticked the WhatsApp box (or agreed at the desk) get them.
- **Send a reminder by hand**: on a class's **Students** list (*Classes* page) or a student's page, press **Send a WhatsApp reminder**. Choose the message (class reminder, balance due, or any other approved one), check *What … will get*, untick anyone you want to leave out, and **Send**. Students who haven't agreed to WhatsApp, who have nothing due (balance reminder) or whose class has already started (class reminder) are shown but not sent to. If a desk invoice has no due date, the balance reminder says it is due today. Managers and admins only. Every send appears under *History*.
- **Send / schedule**: choose an approved template, fill its values (placeholders such as `{name}`, `{course}`, `{end_date}`, `{balance}` are filled per student), pick students (only opted-in students are messaged), **Send now** or **Schedule**.
- **Automatic reminders**: rules such as *Renewal reminder 5 days before an enrolment ends*, *Class reminder 1 day before start*, *Payment reminder 3 days before an invoice is due* (negative = overdue), *Enrolment confirmation*, *Payment confirmation*. Switch each on/off. Each reminder goes once per student and event. Enabling a renewal rule replaces the built-in renewal reminder.
- **Templates**: *Sync from Meta*, or *Add manually* (exact name + language from Meta).
- **Opt-ins**: who may receive messages; *Record opt-in / opt-out* for selected students with a note of how they agreed. New students can also be marked as agreed on the *New student* form. Website sign-ups opt in with a checkbox; replies of **STOP**/**START** update it automatically.
- **History**: every send with status (*Scheduled, Sent, Delivered, Read, Failed, No opt-in…*); cancel scheduled sends; **Retry failed** for eligible failures.

## Bookings

Students book on the website: choose a plan, batch and start date → their details and emergency contact → health (one tap for "I'm fit and healthy"; the list of conditions only opens if they have something to tell you) → (teacher training only) a few questions about their practice → **Agree & sign** on one screen: read the consent form, tick once, and sign by typing their name (or drawing) → pay. The price is shown at the top of every step. Under-18s need a parent or guardian to co-sign.

**Set up first**: on the *Classes* page, give each class its prices, class times with seats (bookings stop when full), and put it on the website. Deposits, start dates for teacher-training groups and the youngest age are all set there too.

**Returning students** whose details and health answers are on file (signed within the last year) see "Welcome back!" and confirm them in one tap instead of filling them in again. If something has changed, they go through the questions as normal.

**What happens after payment**
- **Every booking is confirmed at once**, including teacher training (on the full fee or the deposit): the student record (new students), enrolment in the chosen class time, invoice, receipt and the signed consent form (PDF) are created automatically. There is no certificate or proof to upload and nothing to approve.
- **Health conditions never stop a booking.** The student ticks what applies (the doctor question for heart, BP-type conditions is optional) and carries on. Trainers get a "Health note for the trainer" notification so they can adapt the student's practice; the answers are on the student's page (*Health* card) and in the class's **Students** list (*Classes* page), where an instructor taps *Mark as read* once they've seen it.

**Didn't finish** (on the *Bookings* page) lists students who started a booking in the last 30 days but didn't pay, most recent first, with their mobile number (tap to call on a phone) and the step where they stopped. These are warm leads: a quick call often helps with a question or a payment problem. Rows marked *Booked since* have already booked that class, so skip them. Unfinished bookings close by themselves after 7 days.

**Needs your OK** only appears on the *Bookings* page if a booking is ever held for review. Nothing is held today; the tools below (approve, ask for more, offer another class, say no and refund) are kept for that case:
- **Approve** — confirms it with the held payment.
- **Ask for more info** — the student sees your message on their booking page and can reply or upload a file. The website does not message them, so also call or WhatsApp them.
- **Offer another class** — their payment moves across; if they accept, the booking is confirmed straight away; if not, they are refunded.
- **Say no and refund** — the full payment goes back through Razorpay (5–7 working days); the student sees your reason. Razorpay keeps its fee on refunds.

Confirmed bookings are cancelled through the studio, following the refund policy (refund from *Online Payments*).

## Online Payments

Payments made on the website through Razorpay (setup: *docs/SETUP_RAZORPAY.md*). Booking payments waiting for review show as **Held**; payments returned when a booking is declined show as **Refunded**.
- Banner shows **Test mode** (no real money) or **Live mode**.
- Totals: collected, refunded, **needs review**, abandoned/failed.
- Click an order: student, what it was for, Razorpay ids, payment method, fee, refunds, link to the invoice.
- **Needs review** = money received but not applied (e.g. the invoice was paid in cash meanwhile). Refund it, or record it manually against the right invoice.
- **Refund…**: full or partial, with a reason. The invoice's paid amount is reduced to match; the money returns to the student's card/UPI/bank in 5–7 working days.
- **Check open payments now**: asks Razorpay about checkouts that were not finished (also done automatically every few minutes).

Successful online payments appear on the invoice like any other payment (mode UPI/Card/Bank, reference = Razorpay payment id) with an automatic receipt.

## Audit Log & Jobs

- **Background jobs**: last run time of the job runner (scheduled WhatsApp, automatic reminders, daily renewal check, payment recovery) and **Run now**. If it has not run for 30 minutes, the scheduler needs attention (see DEPLOYMENT.md).
- **Website connection** → **Test website connection**: asks the website to refresh right now and says what happened — *Connected*, or exactly what is wrong and which setting to fix (a setting not filled in on Render, an address that isn't the website — e.g. a domain still showing a parking page — or a secret that doesn't match the website's). Run it after any change to the website address or the Render/Vercel settings.
- **Audit log**: filter by action (e.g. `REFUND`, `CONTENT`, `ACCOUNT`, `WA_`).

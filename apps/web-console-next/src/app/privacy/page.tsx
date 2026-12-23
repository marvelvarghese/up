import type { Metadata } from "next";
import { Contact, LegalPage } from "@/components/legal/legal-page";
import { LEGAL, SERVER_STORES } from "@/lib/legal";

export const metadata: Metadata = { title: "Privacy policy · Up" };

/** The privacy policy (up-launch LN-3), written from the retention page. Public: no sign-in. */
export default function PrivacyPage() {
  return (
    <LegalPage title="Privacy policy" testId="privacy-page">
      <section>
        <h2>Who we are</h2>
        <p>
          Up is a messaging service provided by {LEGAL.company}, a company registered in {LEGAL.country} (“we”, “us”).
          This policy explains what we keep about you, why, for how long, and how to have it deleted. Questions go
          to <Contact />.
        </p>
      </section>

      <section>
        <h2>The short version</h2>
        <ul>
          <li>
            Your messages, photos, files, voice notes and Status updates are <strong>end-to-end encrypted</strong>:
            they are locked on your device and only the people you send them to can unlock them. Our server stores
            and passes on locked data it cannot read, and we have no key that opens it.
          </li>
          <li>We keep the minimum needed to run the service, each for a set time, listed below.</li>
          <li>We do not show ads, sell your data, or use third-party trackers.</li>
          <li>You can delete your account, and what we keep about you with it, in Settings at any time.</li>
        </ul>
      </section>

      <section data-testid="privacy-server-stores">
        <h2>What our server keeps</h2>
        <p>This is everything our server keeps about you. Nothing here is the content of what you send.</p>
        {SERVER_STORES.map((section) => (
          <div key={section.title} className="mt-5">
            <h3 className="mb-2 font-medium">{section.title}</h3>
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-left text-sm">
                <thead className="bg-muted/50 text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 font-medium">What</th>
                    <th className="w-2/5 px-3 py-2 font-medium">How long</th>
                  </tr>
                </thead>
                <tbody>
                  {section.items.map((item) => (
                    <tr key={item.what} className="border-t align-top" data-tables={item.tables.join(" ")}>
                      <td className="px-3 py-2">{item.what}</td>
                      <td className="px-3 py-2 text-muted-foreground">{item.kept}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ))}
      </section>

      <section>
        <h2>What stays on your devices</h2>
        <p>
          Your message history, the keys that unlock it, and the photos and files you open are kept in your browser,
          encrypted, on the devices you use. We cannot see them or recover them for you: if you lose every device
          you were signed in on, that history is gone.
        </p>
      </section>

      <section data-testid="privacy-link-previews">
        <h2>Link previews</h2>
        <p>
          If you turn link previews on, then when you type a web address into a message your device asks our server for that page&apos;s title,
          description and picture, so that your browser never contacts the site itself. Our server fetches the page,
          answers, and keeps nothing: the address is not stored and not written to any log. The preview then travels
          inside your encrypted message, so the people you send it to see it without their devices contacting the
          site or us. Previews are off until you turn them on in Settings, under Privacy; while they are off, your
          device never asks.
        </p>
        <p>
          The page is fetched while you are still typing, a moment after the address is complete, and before you
          send. A link that works only once (a sign-in link, an unsubscribe or confirmation link) can be used up by
          that fetch. Leave previews off, or turn them off before pasting such a link. To look the address
          up, our server also asks Cloudflare&apos;s name service for the site&apos;s name, though not the rest of the address.
        </p>
      </section>

      <section>
        <h2>Why we keep it</h2>
        <ul>
          <li>To provide the service you asked for: signing you in, delivering messages, showing who is in your workspaces.</li>
          <li>To keep it secure: your sign-in history helps you and us spot sign-ins that were not you.</li>
          <li>To send the emails the service needs: sign-in codes and invitations.</li>
        </ul>
        <p>We do not use your data for advertising or to train models, and we do not sell it.</p>
      </section>

      <section>
        <h2>Who else handles it</h2>
        <ul>
          <li>
            <strong>Cloudflare</strong> runs the computers and storage the service lives on and sends our emails. It
            processes data only to provide those services to us.
          </li>
          <li>
            <strong>Your browser’s push service</strong> (from Google, Mozilla or Apple, depending on your browser)
            carries a wake-up signal to your device if you turn on notifications. The signal contains no message
            content.
          </li>
          <li>
            <strong>Calls.</strong> A call’s sound goes directly between the two devices where their networks allow
            it; the person you call can then see your device’s IP address, and you theirs. Where the networks do not
            allow it, the call passes through a relay run by Cloudflare, which sees the two IP addresses, when the
            call happened and how much data it carried, and cannot hear it. In Settings you can choose to always use
            the relay. We keep no record of your calls on our servers: the note of a call in a chat is stored only on
            your devices. If you allow notifications, a call can ring a device that has Up closed: your device tells
            our server that it is starting a call, and the server asks Apple’s, Google’s or your browser’s push
            service to wake the other person’s device. That signal says only that a call is ringing, never who is
            calling.
          </li>
          <li>We may disclose data where the law requires it. Because of the encryption, we cannot disclose the content of your messages.</li>
        </ul>
      </section>

      <section>
        <h2>Deleting your account</h2>
        <p>
          In Settings → Profile → Delete account, type your email to confirm. If you are the last owner of a
          workspace that still has other members, make someone else an owner first. We then delete your devices and
          the messages waiting for them, the photos and files you uploaded, your Status, your memberships, your sign-in
          records, the emails we sent you, your photo and your account.
        </p>
        <p>
          What remains: messages already delivered, which live only on the other members’ devices; messages you sent
          that are still waiting for someone else’s device (locked, and gone within 30 days); and workspace activity
          records that name you only by an internal id, until they are 365 days old.
        </p>
      </section>

      <section>
        <h2>Your choices and rights</h2>
        <ul>
          <li>You can see and change your name, “about” line and photo in Settings → Profile.</li>
          <li>You can see your devices and remove any of them in Settings → Devices.</li>
          <li>You can delete your account at any time, as above.</li>
          <li>
            For anything else, including a copy of what we hold about you or a complaint, write to <Contact />. You
            may also have rights under the law where you live, including the Digital Personal Data Protection Act,
            2023 in India.
          </li>
        </ul>
      </section>

      <section>
        <h2>Age</h2>
        <p>Up is for people aged 18 and over.</p>
      </section>

      <section>
        <h2>Changes</h2>
        <p>
          If we change this policy we will update the date at the top, and tell you in the app before a change that
          affects what we keep or how we use it takes effect.
        </p>
      </section>
    </LegalPage>
  );
}

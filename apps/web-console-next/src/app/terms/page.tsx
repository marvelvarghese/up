import type { Metadata } from "next";
import Link from "next/link";
import { Contact, LegalPage } from "@/components/legal/legal-page";
import { LEGAL } from "@/lib/legal";

export const metadata: Metadata = { title: "Terms of service · Up" };

/** The terms of service (up-launch LN-3). Public: no sign-in. */
export default function TermsPage() {
  return (
    <LegalPage title="Terms of service" testId="terms-page">
      <section>
        <h2>The agreement</h2>
        <p>
          These terms are an agreement between you and {LEGAL.company}, a company registered in {LEGAL.country}{" "}
          (“we”, “us”), for your use of Up. By creating an account or using Up you accept them. If you do not
          accept them, do not use Up. How we handle your data is explained in our{" "}
          <Link href="/privacy" className="font-medium text-up-accent hover:underline">privacy policy</Link>.
        </p>
      </section>

      <section>
        <h2>Who can use Up</h2>
        <p>
          You must be 18 or older and able to enter into a binding agreement. If you use Up for an organisation,
          you confirm you may accept these terms for it.
        </p>
      </section>

      <section>
        <h2>Your account and devices</h2>
        <ul>
          <li>You sign in with a code we email you. Keep access to that email address and to your devices secure.</li>
          <li>
            Your messages are locked with keys that exist only on your devices. We cannot read them, and we cannot
            recover them if you lose every device you were signed in on.
          </li>
          <li>You are responsible for what happens on your account. Tell us at once if you think someone else has used it.</li>
        </ul>
      </section>

      <section>
        <h2>Workspaces</h2>
        <p>
          Up is organised in workspaces. A workspace’s owners and admins decide who belongs to it and can remove
          members. If you are removed, you stop receiving that workspace’s new messages.
        </p>
      </section>

      <section>
        <h2>Your content</h2>
        <p>
          What you send through Up is yours. You give us only the permission we need to store and deliver it in
          its encrypted form. Because we cannot read it, you alone are responsible for it and for having the right
          to send it.
        </p>
      </section>

      <section>
        <h2>Acceptable use</h2>
        <p>You agree not to use Up to:</p>
        <ul>
          <li>break the law, or help anyone else do so;</li>
          <li>harass, threaten, defraud or exploit anyone, or share content that sexually exploits children;</li>
          <li>send spam or bulk unsolicited messages;</li>
          <li>spread malware, or attempt to break into, overload, probe or disrupt Up or anyone’s account;</li>
          <li>pretend to be someone you are not;</li>
          <li>copy, resell or reverse-engineer the service, except where the law allows it.</li>
        </ul>
      </section>

      <section>
        <h2>Suspension and ending</h2>
        <p>
          You can stop using Up and delete your account at any time in Settings. We may suspend or close an account
          that breaks these terms or puts others or the service at risk, and will tell you why unless the law or
          safety prevents it.
        </p>
      </section>

      <section>
        <h2>The service</h2>
        <p>
          We work to keep Up available and secure, and we may change, add or remove features. Up is provided “as
          is” and “as available”: to the extent the law allows, we make no promise that it will be uninterrupted,
          error-free or fit for a particular purpose.
        </p>
      </section>

      <section>
        <h2>Liability</h2>
        <p>
          To the extent the law allows, we are not liable for indirect or consequential losses, or for loss of data,
          profits or business, arising from your use of Up. Nothing in these terms limits liability that cannot be
          limited by law.
        </p>
      </section>

      <section>
        <h2>Changes to these terms</h2>
        <p>
          We may update these terms. We will change the date at the top and, for significant changes, tell you in
          the app before they take effect. If you keep using Up after that, you accept the new terms.
        </p>
      </section>

      <section>
        <h2>Law and disputes</h2>
        <p>
          These terms are governed by the laws of {LEGAL.country}. Disputes will be heard by the courts of{" "}
          {LEGAL.country}, without taking away any right you have to bring a claim where you live.
        </p>
      </section>

      <section>
        <h2>Contact</h2>
        <p>
          Questions about these terms go to <Contact />.
        </p>
      </section>
    </LegalPage>
  );
}

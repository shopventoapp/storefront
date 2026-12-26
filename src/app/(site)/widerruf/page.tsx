import { WithdrawalPage } from "@/components/withdrawal";
import { pageMetadata } from "@/lib/metadata";
import { platformMode } from "@/lib/platform";
export const metadata = pageMetadata("/widerruf");
export default function Page() {
  if (platformMode) return <WithdrawalPage title="Widerruf" />;
  return (
    <WithdrawalPage
      title="Cancellation rights"
      placeholder={
        <>
          <h2>Replace before publishing</h2>
          <p>
            This is a demo placeholder. Add the information required for your
            business and have it reviewed before publishing. This fictional
            atelier has no real address or contact details.
          </p>
          <p>
            The connected installation settings can link to your own legal
            pages.
          </p>
          <a className="text-link" href="/">
            Back to home
          </a>
        </>
      }
    />
  );
}

/**
 * A payment's receipt in a list. The address of a photo is long and says nothing, so it is
 * shown as "Open"; a reference that is not an address is shown as it is.
 */
export function ReceiptLink({ receipt }: { receipt: string }) {
  if (!receipt.startsWith("https://")) return <>{receipt || "-"}</>;
  return (
    // The rows of the lists open something else when clicked.
    <a href={receipt} target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()}>
      Open
    </a>
  );
}

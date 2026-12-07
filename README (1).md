 Smart Payment Demo

For amounts up to ₹10,000, the demo uses one combined QR/payment request and, when marked PAID, creates separate **internal demo receive entries** for each split part.

For amounts above ₹10,000, the existing project routes to bank transfer and does not use the split/QR flow.

Important: separate receive entries are simulated internal records only. A real UPI/bank payment remains one transaction unless an authorized payment provider performs separate settlements.

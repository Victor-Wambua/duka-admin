# M-Pesa message and CSV formats

> **Synthetic.** These formats are modelled on the general shape of till and pay-bill "money received" notifications. They are **not** copied from real messages and have **not** been checked against live traffic or a real statement export. Treat the parser as a documented example to adapt, not as a statement of what any telecom actually sends. The demo data uses fake names and phone numbers in the `0700 000 xxx` range.

Parsing lives in [`server/domain/mpesaParser.ts`](../server/domain/mpesaParser.ts) and is covered by tests in [`server/test/payments.test.ts`](../server/test/payments.test.ts).

## Pasted SMS text

Two shapes are accepted. Several messages can be pasted at once, one per line or several per line.

```
A  SHK3A9X2PQ Confirmed. You have received Ksh1,500.00 from JOHN KAMAU 0700000001 on 12/11/26 at 2:14 PM. Account Number D-0123. New business balance is Ksh12,345.00.

B  SHK3A9X2PQ Confirmed. Ksh1,500.00 received from 254700000001 JOHN KAMAU. Account Number D-0123 New Utility balance is Ksh12,345.00.
```

| Field     | Rule                                                                                                                                     |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Code      | Message starts with 10 letters or digits then `Confirmed`. Stored upper-case; **unique**: a code seen before is skipped.                 |
| Amount    | `Ksh` followed by digits with optional thousands commas. Must be a whole number of shillings. `Ksh10.50` is rejected on purpose.         |
| Direction | The word `received` must appear. Anything else (money sent, airtime, balance) is rejected with a reason.                                 |
| Sender    | After `from`: an optional phone (`07…`, `01…`, `+254…`, `254…`) and a name. The name is upper-cased; the phone is normalised to `2547…`. |
| Time      | `d/m/yy at h:mm AM/PM`, read as Nairobi time (UTC+3). If absent, the moment of import is used.                                           |
| Account   | `Account Number X` or `Account: X`. Matched against order numbers such as `D-0123`, `d0123`, `ORD 123` or `#123`.                        |

Anything the parser cannot read is returned with a reason and shown in the import dialog; nothing is silently dropped.

## CSV import

A header row, then one payment per row. Column names are case-insensitive and a few aliases are understood.

| Column      | Aliases                                     | Required | Example             |
| ----------- | ------------------------------------------- | -------- | ------------------- |
| `code`      | `receipt`, `receipt no`, `transaction code` | yes      | `SHK3A9X2PQ`        |
| `time`      | `completion time`, `date`, `received at`    | yes      | `2026-03-10 08:15`  |
| `amount`    | `paid in`                                   | yes      | `1500` or `"1,500"` |
| `phone`     | `msisdn`                                    | no       | `0700 000 003`      |
| `name`      | `sender`, `sender name`                     | no       | `WANJIKU TEST`      |
| `reference` | `account`, `account number`, `ref`          | no       | `D-0007`            |

Times without a zone are read as Nairobi time. Importing the same file twice is safe: existing codes are skipped and reported.

```csv
code,time,amount,phone,name,reference
SHK3A9X2PQ,2026-03-10 08:15,1500,0700 000 003,WANJIKU TEST,D-0007
```

## What happens next

Every imported payment lands in the Payments inbox as `pending`. It is scored against orders that still owe money (see the case study for the heuristic), and a person confirms or rejects the suggestion. Nothing is applied to an order automatically.

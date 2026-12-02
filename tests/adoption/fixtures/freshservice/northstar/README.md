# Northstar Fabrication

These are invented response bodies from one Freshservice v2 desk for a 160-person
fabrication company. Every address uses example.com. The fixture follows the
[Freshservice export instructions](https://support.freshservice.com/support/solutions/articles/50000006341-exporting-tickets)
and the [API response schemas](https://api.freshservice.com/). Files represent
saved response pages, with pageable lists left in their original envelopes.
`ticket-2004.json` represents the individual endpoint used to collect ticket
attachment metadata. The archived ticket was selected by ID as documented in the
[archival guide](https://support.freshservice.com/support/solutions/articles/50000005618-ticket-archival).

The fixture includes overlapping pages, a shared-email conflict, inactive
people, private notes, explicit UTC offsets, multilingual text, a long
diagnostic, a custom status, archived/deleted/spam examples, department and
group metadata, and links with no supplied attachment bytes. The suite
`tests/adoption/freshservice-move-in.mjs` checks the counts against the native
store and checks the first five tickets through the owner and employee doors.

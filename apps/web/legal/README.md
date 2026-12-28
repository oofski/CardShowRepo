# Terms and privacy

A text of a lawyer is one file: `terms/2027-03-01.md` or `privacy/2027-03-01.md`. The name is the day from which it holds, from noon UTC on. A new text is a new file, and a text whose day has come stays as it was. A draft never belongs here.

The first line is for us, and the website does not show it:

```
Reviewed by a lawyer: 2027-02-20

## 1. Who we are

A paragraph. **Bold** is possible, and so are https://example.com and help@example.com.

- A point
- Another one
```

The web server does not start with a text that is not finished, and `npm run legal:check` says why.

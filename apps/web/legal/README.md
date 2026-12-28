# Terms and privacy

**Only a text that a lawyer has written or looked through belongs here, and never a draft.** As soon as a version of the website with it is out, everybody can read it, also before its day.

Each text is one file: `terms/2027-03-01.md` or `privacy/2027-03-01.md`. The name is the day from which it is in force, from noon UTC on (that is the morning in the United States).

## Put a text in

1. On GitHub open the folder `apps/web/legal`, then "Add file" and "Create new file".
2. Type the name with its folder in front, such as `terms/2027-03-01.md`.
3. Write the first line as below, with the day on which the lawyer has seen the text. The website does not show this line. Then an empty line, and the text.
4. Choose "Commit changes" and a new branch with a pull request. When all checks are green, it can be merged, and then the new version of the website put out. When one is red, "legal:check" says which lines of the file are wrong, and what to do.

```
Reviewed by a lawyer: 2027-02-20

## 1. Who we are

A paragraph in one line, however long it is. **Bold** is possible, and https://example.com and help@example.com become links.

### 1.1 A smaller heading

- A point
- Another one
```

Everything else is shown as it is typed. There are no tables, no pictures and no lists in a list. Numbers such as 1.1 or (a) are typed by hand.

## Change a text

**Never change, rename or delete a file whose day has come.** People have agreed to exactly this one. Add a new file with a new day. Before its day a text can still be changed.

On that day the app shows everybody who has an account that there are new terms. Nothing has to be started anew.

The web server does not start with a text that is not finished. `npm run legal:check` says the same on your own machine.

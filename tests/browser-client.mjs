// The browser client as the scenarios see it: its form and its first page.

/** Open the listener's page and sign in for this tab only. */
export async function connect(page, listen, token) {
  await page.goto("http://" + listen);
  await page.getByTestId("token").fill(token);
  await page.getByTestId("connect").click();
  await page.getByTestId("status").waitFor();
}

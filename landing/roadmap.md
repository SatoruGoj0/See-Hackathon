# Roadmap

## Done
- Landing page, Google sign-in and onboarding (age, student, intentions, interests, intro)
- Feeds for Friendship and Collaboration, split into In network and Out network, loaded page by page
- Spaces with chat, SEEGuide topics and games (Two Truths and a Lie, Would You Rather)
- Leaving a Space and clearing its chat for yourself
- Profile with interests, city and the choice to meet people from other countries
- Test account that works without signing in
- Self-hosted API on the shared SEE database, with tests
- Sign-in with email and password or Google, minimum age 16
- Email confirmation and password reset through Resend
- Encrypted chat messages and intros, per-role database rights

## Next
- Matching service that puts people into Spaces (replaces `assignSpaces()`)
- Out network recommendations based on interests and location
- Instant chat updates instead of checking every 3 seconds (SSE with Postgres LISTEN/NOTIFY)

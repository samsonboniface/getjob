. Login First (Gate Before Using the Site)
Require login before access: When someone visits the site, they must sign in (or register for an account) before they can browse/post jobs or apply.

Choose a role or use one account: Let users sign up and log in with email/password (or Google login via a service like Supabase or Firebase), and optionally pick whether they are Looking for a Job, Posting a Job, or Both.

Protect actions & data: Redirect logged-out visitors to the login screen, and keep the user's session active across page refreshes with a Log out button in the header.

2. Posting a Job (Job Owner Flow)
Create a job listing: A logged-in user can open a "Post a Job" form and fill in:

Job title

Company name

Location

Job type (e.g., Full-time, Part-time, Contract)

Optionally mark the listing as a local job. Job posters can also describe any other job type.

Provide a separate "Post local job" action that opens this form with the local-job option selected.

Salary / pay (optional)

Job description & requirements

Where/how to apply (e.g., built-in site application form, external apply link, or contact email)

Link job to owner: Save the logged-in user's ID as ownerId on the job so the site knows who owns that listing.

Publish immediately: Once submitted, the job appears on the main job board so job seekers can find it.

3. Finding Jobs & Seeing Where to Apply (Job Seeker Flow)
Search & filter jobs: Logged-in job seekers can search by keyword, title, company, or location, and filter by job type. A dedicated "Local jobs" destination shows only local listings.

View job details & where to apply: Opening any job shows the full details and clearly displays where/how to apply, such as:

An "Apply on Site" button/form (sends their application directly to the job owner), and/or

The external application link or application email/instructions set by the job owner.

4. Applying & Job Owner Seeing Applications
Submitting an application: When a logged-in job seeker applies through the site, they submit their name, email, and phone number. For normal jobs, they can optionally upload a PDF or Word CV and add a cover note. For local jobs, they describe their relevant experience instead of adding a cover note. The application is linked to that specific job.

Job owner inbox / applicants view:

Only the owner of that job can view applications sent to their listing.

In a "My Jobs" / "Applicants" section, the job owner sees each job they posted, how many people applied, and the list of applicants (who applied, when they applied, their contact info, cover note or local-job experience, downloadable CV when provided, and status: New, Reviewed, Shortlisted, or Approved).

Job seeker confirmation: The applicant sees a confirmation that their application was sent and can check jobs they have already applied to so they don't apply twice by mistake.

5. Simple Data Flow Summary
User logs in 
→
→ site loads user profile & session.

Owner posts a job 
→
→ saved with ownerId 
→
→ visible on the job board.

Seeker searches & opens a job 
→
→ sees job details + where/how to apply.

Seeker applies 
→
→ application saved under that jobId 
→
→ owner sees the applicant in their dashboard.

6. Premium Job Posting
Each account gets 5 lifetime job posts. After those are used, publishing more jobs requires GETJOB Premium at ₦10,000 per month. The posting limit is enforced in Supabase so it also applies to direct database requests; deleting a job does not restore a free post.

To enable paid checkout:

1. Run the updated `supabase-schema.sql` in the Supabase SQL editor.
2. Create a monthly Paystack plan priced at NGN 10,000 and note its plan code.
3. Configure these Supabase Edge Function secrets: `PAYSTACK_SECRET_KEY`, `PAYSTACK_PLAN_CODE`, and `GETJOB_SITE_URL` (the public HTTPS URL of the deployed GETJOB site). Supabase supplies its project URL and keys automatically; never put the Paystack secret in browser code.
4. Deploy `initialize-premium-checkout` and `verify-premium-payment` with JWT verification enabled. Deploy `paystack-webhook` without JWT verification; it authenticates Paystack requests using the webhook signature (`supabase functions deploy paystack-webhook --no-verify-jwt`).
5. In Paystack, configure the webhook URL as `https://<project-ref>.supabase.co/functions/v1/paystack-webhook` and subscribe to `charge.success`, `subscription.create`, `subscription.disable`, and `subscription.not_renew`.

The browser only starts checkout and displays plan status. Supabase verifies each charge with Paystack and updates the posting entitlement; webhook events keep recurring subscription status in sync.

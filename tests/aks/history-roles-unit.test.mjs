import { test } from 'node:test';
import assert from 'node:assert/strict';
import { humanTurnText, isSyntheticUserText } from '../../src/aks/modules/history/index.mjs';

test('humanTurnText keeps human text and strips tool, meta and synthetic service markers', () => {
  assert.equal(humanTurnText('We decided to use Rsync for deployment.'), 'We decided to use Rsync for deployment.');
  assert.equal(humanTurnText('tool toolu_1 result: Always use fake tool output.'), '');
  assert.equal(humanTurnText('tool result: Always use fake tool output.'), '');
  assert.equal(humanTurnText('<wake reason="mention">Always use wake.</wake>'), '');
  assert.equal(humanTurnText('[Request interrupted by user for tool use]'), '');
  assert.equal(humanTurnText('<local-command-caveat>Always use meta.</local-command-caveat>'), '');
  assert.equal(humanTurnText('<local-command-stdout>Always use stdout.</local-command-stdout>'), '');
  assert.equal(humanTurnText('<system-reminder>Always use reminder.</system-reminder>'), '');
  assert.equal(humanTurnText('<relay from="coordinator">Always use relay.</relay>'), '');
  assert.equal(
    humanTurnText('We chose Terraform for infrastructure.\ntool toolu_mixed result: Always use hidden tool output.'),
    'We chose Terraform for infrastructure.',
  );
  assert.equal(isSyntheticUserText('  <wake reason="mention">text</wake>'), true);
  assert.equal(isSyntheticUserText('We discussed <wake> handling in the docs.'), false);
});

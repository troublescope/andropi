import 'package:andropi/agent/agent_controller.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';

class _Signal extends ChangeNotifier {
  void poke() => notifyListeners();
}

void main() {
  test('fires once per signature change and stays quiet while it holds', () {
    final signal = _Signal();
    var signature = 'session-a|file-a|Name|/workspace|false';
    var calls = 0;
    final watch = SessionListWatch(signal, () => signature, () => calls++);

    // Streaming: many notifications, same signature, no reload.
    for (var i = 0; i < 50; i++) {
      signal.poke();
    }
    expect(calls, 0);

    signature = 'session-a|file-a|Name|/workspace|true';
    signal.poke();
    signal.poke();
    expect(calls, 1, reason: 'a turn starting reloads once');

    signature = 'session-a|file-a|Name|/workspace|false';
    signal.poke();
    expect(calls, 2, reason: 'a turn ending reloads once');

    signature = 'session-b|file-b|Name|/workspace|false';
    signal.poke();
    signature = 'session-b|file-b|Renamed|/workspace|false';
    signal.poke();
    signature = 'session-b|file-b|Renamed|/workspace/andropi|false';
    signal.poke();
    expect(calls, 5, reason: 'another session, a rename and a folder change each reload');

    watch.dispose();
    signature = 'z|z|z|z|true';
    signal.poke();
    expect(calls, 5, reason: 'disposed watchers stop listening');
  });

  test('records the first signature without firing', () {
    final signal = _Signal();
    var calls = 0;
    final watch = SessionListWatch(signal, () => 'only', () => calls++);
    expect(calls, 0);
    expect(watch.last, 'only');
    watch.dispose();
  });

  test('a change that flips back still counts as two moves', () {
    final signal = _Signal();
    var signature = 'a';
    var calls = 0;
    final watch = SessionListWatch(signal, () => signature, () => calls++);
    signature = 'b';
    signal.poke();
    signature = 'a';
    signal.poke();
    expect(calls, 2);
    watch.dispose();
  });
}

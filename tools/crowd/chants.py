"""The chants: terrace songs as the home end sings them at the other lot (and the odd one for their own side).

Each is a list of syllables on a beat grid at BPM: (text as it's sung, note or None for shouted, beats), "-" for a
rest, and slots for names: {'slot': 'P4'} (an opposing player's full name over four beats), {'slot': 'P2'} (his
surname over two), {'slot': 'T2'} (a team over two: the opposition, or with own=True their own side). The tunes are
all made up here (no songs are borrowed). `about`: who it's sung at; `when`: the moments the game picks it for."""

BPM = 120

def rep(line, n): return [s for _ in range(n) for s in line]

CHANTS = {
    # the classic: his dick is offside
    'offside': {'about': 'player', 'when': ['any', 'offside'], 'sylls': [
        ('his', 'G3', .5), ('dick', 'G3', .5), ('is', 'B3', .5), ('off', 'D4', .5), ('side', 'B3', 1), ('-', None, 1),
        ('his', 'G3', .5), ('dick', 'G3', .5), ('is', 'B3', .5), ('off', 'D4', .5), ('side', 'E4', 2),
        {'slot': 'P4'},
        ('his', 'G3', .5), ('dick', 'G3', .5), ('is', 'B3', .5), ('off', 'A3', .5), ('side', 'G3', 2.5)]},
    'wanker': {'about': 'player', 'when': ['any', 'foul-against'], 'sylls': rep([
        {'slot': 'P2'}, ('you\'re', 'B3', .5), ('a', 'B3', .5), ('wan', 'D4', .5), ('ker', 'B3', 1.5), ('-', None, 1)], 2)},
    'willy': {'about': 'player', 'when': ['any'], 'sylls': [
        ('he\'s', 'D4', .5), ('got', 'D4', .5), ('a', 'D4', .5), ('ti', 'E4', .5), ('ny', 'D4', .5), ('wil', 'B3', .5), ('ly', 'G3', 1),
        ('he\'s', 'D4', .5), ('got', 'D4', .5), ('a', 'D4', .5), ('ti', 'E4', .5), ('ny', 'D4', .5), ('wil', 'B3', .5), ('ly', 'A3', 1),
        {'slot': 'P4'},
        ('he\'s', 'D4', .5), ('got', 'D4', .5), ('a', 'D4', .5), ('ti', 'E4', .5), ('ny', 'D4', .5), ('wil', 'A3', .5), ('ly', 'G3', 2)]},
    'score': {'about': 'player', 'when': ['winning'], 'sylls': [
        {'slot': 'P2'}, ('what\'s', 'D4', .5), ('the', 'D4', .5), ('score', 'B3', 2), ('-', None, 1),
        {'slot': 'P2'}, {'slot': 'P2'}, ('what\'s', 'D4', .5), ('the', 'D4', .5), ('score', 'G3', 2.5)]},
    'shit': {'about': 'team', 'when': ['any', 'miss'], 'sylls': rep([
        ('you\'re', 'D4', .5), ('shit', 'D4', 1), ('and', 'B3', .5), ('you', 'D4', .5), ('know', 'E4', .5), ('you', 'D4', .5), ('are', 'B3', 1.5), ('-', None, .5)], 2)},
    'whoareya': {'about': 'team', 'when': ['early', 'any'], 'sylls': rep([('who', 'D4', 1), ('are', 'D4', .5), ('ya', 'B3', 1.5)], 3) + [
        ('who', 'D4', 1), ('are', 'D4', .5), ('yaaa', 'G3', 2.5)]},
    'cheating': {'about': 'team', 'when': ['foul-against', 'card-for'], 'sylls': rep([
        ('same', 'D4', 1), ('old', 'D4', 1), {'slot': 'T2'}, ('al', 'D4', .5), ('ways', 'E4', .5), ('chea', 'D4', .5), ('ting', 'B3', 1.5)], 2)},
    'referee': {'about': 'ref', 'when': ['card-against', 'foul-for'], 'sylls': rep([
        ('the', 'G3', .5), ('re', 'B3', .5), ('fe', 'B3', .5), ('ree\'s', 'B3', .5), ('a', 'B3', .5), ('wan', 'D4', .5), ('ker', 'B3', 2)], 2)},
    'notsinging': {'about': 'team', 'when': ['goal-for'], 'sylls': rep([
        ('you\'re', 'B3', .5), ('not', 'B3', .5), ('sing', 'D4', .5), ('ing', 'D4', .5), ('a', 'E4', .5), ('ny', 'D4', .5), ('more', 'B3', 2)], 2)},
    'easy': {'about': 'team', 'when': ['comfortable'], 'sylls': rep([('ea', 'D4', 1), ('sy', 'B3', 1)], 4)},
    'sneaking': {'about': 'team', 'when': ['late-winning'], 'sylls': rep([
        ('we', 'B3', .5), ('can', 'B3', .5), ('see', 'D4', .5), ('you', 'D4', .5), ('snea', 'E4', .5), ('king', 'D4', .5), ('out', 'B3', 2)], 2)},
    'sitdown': {'about': 'team', 'when': ['foul-for', 'any'], 'sylls': rep([
        ('sit', 'D4', .5), ('down', 'D4', .5), ('shut', 'B3', .5), ('up', 'B3', 1.5)], 2)},
    # the goal kick: a rising "oooooh" as their keeper runs up, then...
    'goalkick': {'about': 'keeper', 'when': ['goalkick-against'], 'sylls': [
        ('ooh', ['G3', 'A3', 'B3', 'C4', 'D4', 'E4'], 3), ('you\'re', 'E4', .5), ('shit', 'E4', .5), ('aah', 'B3', 2)]},
    # their own
    'comeon': {'about': 'own', 'when': ['losing', 'level', 'any'], 'sylls': rep([
        ('come', 'G3', .5), ('on', 'B3', .5), ('you', 'D4', 1), {'slot': 'T2', 'own': True}], 3)},
}

# The name slots: how many beats the name is sung over (the rest of the slot is a breath), and its notes by how many
# syllables it has (the last one held).
SLOTS = {
    'P4': {'beats': 4, 'sung': 3.0, 'notes': {1: ['E4'], 2: ['E4', 'B3'], 3: ['E4', 'D4', 'B3'], 4: ['E4', 'D4', 'B3', 'G3'], 5: ['E4', 'E4', 'D4', 'B3', 'G3'], 6: ['E4', 'E4', 'D4', 'D4', 'B3', 'G3']}},
    'P2': {'beats': 2, 'sung': 1.5, 'notes': {1: ['D4'], 2: ['D4', 'B3'], 3: ['D4', 'D4', 'B3'], 4: ['D4', 'D4', 'B3', 'B3'], 5: ['D4', 'D4', 'D4', 'B3', 'B3']}},
    'T2': {'beats': 2, 'sung': 1.5, 'notes': {1: ['D4'], 2: ['D4', 'B3'], 3: ['D4', 'D4', 'B3'], 4: ['D4', 'D4', 'B3', 'B3'], 5: ['D4', 'D4', 'D4', 'B3', 'B3']}},
}
